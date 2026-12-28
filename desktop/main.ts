import { google, googleReport, forgetGoogle } from './google-main.ts'
import { googleForChat } from '../src/google-session.ts'
import type { GoogleBridge } from '../src/google-types.ts'
import { reportHtml, type ReportOptions } from '../src/report.ts'
import { writeReport } from './print.ts'
import { ollamaModels } from '../src/ollama.ts'
import { Schedules, type ScheduleAction } from '../src/schedule.ts'
import { defaultRule } from '../src/contracts.ts'
import { evaluate } from '../src/compare.ts'
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { demo, demoBefore } from '../src/demo.ts'
import { checks, maxRuleBytes, parseRule, type Check } from '../src/contracts.ts'
import { compare } from '../src/compare.ts'
import { exportComparison } from '../src/exports.ts'
import { writePrivate } from '../src/private-file.ts'
import { History } from '../src/history.ts'
import { answerQuestion } from '../src/chat.ts'
import { pending } from '../src/checkpoint.ts'
import { clearCheckpoint, runScan } from './runner.ts'
import { providers, modelCatalog } from '../src/providers.ts'
import type { Mode, Pair, ScanConfig } from './bridge.ts'

process.env.PATH = [
  join(homedir(), '.local/bin'),
  join(homedir(), '.npm-global/bin'),
  join(homedir(), '.volta/bin'),
  join(homedir(), '.bun/bin'),
  join(homedir(), '.nvm/current/bin'),
  join(homedir(), '.local/share/fnm/aliases/default/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  // Finder does not inherit the login shell. Do not discover CLIs in a project's PATH on startup.
  ...(app.isPackaged ? ['/usr/bin', '/bin'] : [process.env.PATH]),
].join(':')
const url = pathToFileURL(join(__dirname, 'index.html')).href
let win: BrowserWindow | null = null
let task: AbortController | undefined
let history: History
let schedules: Schedules
let exiting = false
const sample = demo()
const previous = demoBefore()
const snapshot = async (id: number) => {
  if (!Number.isSafeInteger(id) || id < 0) throw new Error('Audit invalide.')
  return { id, data: id === 0 ? await sample : history.read(id) }
}

async function differences(pair: Pair, check: Check) {
  if (typeof check !== 'string' || !Object.hasOwn(checks, check)) throw new Error('Contrôle inconnu.')
  if (pair?.a === -1 && pair.b === 0) return compare(await previous, await sample, check)
  if (!pair || pair.a <= 0 || pair.b <= pair.a)
    throw new Error('Choisis deux audits dans l’ordre chronologique.')
  const { data: a } = await snapshot(pair.a)
  const { data: b } = await snapshot(pair.b)
  return compare(a, b, check)
}

async function saveText(name: string, format: 'json' | 'csv', contents: string) {
  const { filePath, canceled } = await dialog.showSaveDialog(win!, {
    defaultPath: name + '.' + format,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  })
  if (!filePath || canceled) return false
  await writePrivate(filePath, contents)
  return true
}

async function exclusive<T>(fn: (signal: AbortSignal) => Promise<T>) {
  if (task) throw new Error('Une opération est déjà en cours.')
  task = new AbortController()
  try {
    return await fn(task.signal)
  } finally {
    task = undefined
  }
}

function register() {
  const checkpoint = join(app.getPath('userData'), 'en-cours.sqlite')
  const historyPath = join(app.getPath('userData'), 'sillage.sqlite')
  const run = (seed: string, limit: number, config: ScanConfig, signal: AbortSignal) => {
    if (
      typeof seed !== 'string' ||
      seed.length > 4096 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 10000 ||
      typeof config?.javascript !== 'boolean' ||
      [config.sitemap, config.server].some(
        (value) => value !== undefined && (typeof value !== 'string' || value.length > 4096),
      ) ||
      (config.resources !== undefined && typeof config.resources !== 'boolean')
    )
      throw new Error('Paramètres invalides.')
    const { javascript, sitemap, resources, server } = config
    return runScan(
      { seed, limit, javascript, sitemap, resources, server, checkpoint, historyPath },
      signal,
      (total, url) => win?.webContents.send('progress', total, url),
    )
  }
  const changed = () => win?.webContents.send('schedule-update')
  const launch = (id: number) =>
    exclusive(async (signal) => {
      const job = schedules.claim(id)
      changed()
      const auto = join(app.getPath('userData'), 'automatique.sqlite')
      try {
        await clearCheckpoint(auto)
        const current = await runScan(
          {
            seed: job.seed,
            limit: job.limit,
            javascript: job.javascript,
            sitemap: job.sitemap,
            checkpoint: auto,
            historyPath,
            planned: true,
          },
          signal,
          () => {},
        )
        if (exiting) return
        const { id: saved, data } = current
        const before = history.baseline(job.seed, job.javascript, saved, undefined, data.pages.length)
        let info = 'Première mesure dans ce mode de rendu'
        if (before) {
          try {
            const verdict = evaluate(
              compare(history.read(before), data, defaultRule.check),
              defaultRule,
            )
            info =
              (verdict.status === 'unknown' ? 'Comparaison partielle · ' : '') +
              verdict.count +
              ' nouveaux liens vers des 404'
          } catch (e) {
            info = e instanceof Error ? e.message : 'Comparaison indisponible'
          }
        }
        schedules.finish(
          id,
          data.pages.length + ' URL' + (data.truncated ? ' · partiel' : '') + ' · ' + info,
          saved,
        )
      } catch (error) {
        if (!exiting)
          schedules.finish(
            id,
            signal.aborted
              ? 'Visite arrêtée.'
              : error instanceof Error
                ? error.message
                : 'Échec du crawl.',
          )
      } finally {
        try {
          await clearCheckpoint(auto)
        } finally {
          if (!exiting) changed()
        }
      }
    })
  const tick = () => {
    if (!win || exiting || task) return
    const due = schedules.due()
    if (due) void launch(due.id).catch(() => {})
  }
  setTimeout(tick, 2000).unref()
  setInterval(tick, 30000).unref()
  const commands = {
    schedule: async (input?: ScheduleAction) => {
      if (input?.action === 'run') await launch(input.id)
      else if (input !== undefined) schedules.update(input)
      if (input) changed()
      return schedules.list()
    },
    mcpPaths: () => ({
      server: app.isPackaged
        ? join(process.resourcesPath, 'sillage-mcp.cjs')
        : join(__dirname, '..', 'sillage-mcp.cjs'),
      history: historyPath,
    }),
    google: (...args: Parameters<GoogleBridge['google']>) =>
      google(win!, async (id) => (await snapshot(id)).data, ...args),
    saveReportFile: async (id: number, options: ReportOptions, format: 'html' | 'pdf') =>
      writeReport(win!, reportHtml((await snapshot(id)).data, options), format),
    ollamaModels: () => ollamaModels().catch(() => []),
    list: () => history.list(),
    rendered: (seed: string) => history.rendered(seed),
    open: snapshot,
    differences,
    saveRule: (input: unknown) =>
      saveText('sillage-regle', 'json', JSON.stringify(parseRule(input), null, 2) + '\n'),
    async loadRule() {
      const { filePaths, canceled } = await dialog.showOpenDialog(win!, {
        title: 'Charger une règle Sillage',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (canceled || !filePaths[0]) return null
      const info = await stat(filePaths[0])
      if (!info.isFile() || info.size > maxRuleBytes)
        throw new Error('Sélectionne un fichier JSON de 64 Kio maximum.')
      let raw: unknown
      try {
        raw = JSON.parse((await readFile(filePaths[0], 'utf-8')).replace(/^\uFEFF/, ''))
      } catch {
        throw new Error('Le fichier de règle ne contient pas de JSON lisible.')
      }
      return parseRule(raw)
    },
    async saveReport(pair: Pair, input: unknown, format: 'json' | 'csv', redact: boolean) {
      if ((format !== 'json' && format !== 'csv') || typeof redact !== 'boolean')
        throw new Error('Format invalide.')
      const rule = parseRule(input)
      const report = await differences(pair, rule.check)
      return saveText('sillage-comparaison', format, exportComparison(report, rule, format, redact))
    },
    async remove(id: number) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Audit invalide.')
      const { response } = await dialog.showMessageBox(win!, {
        message: 'Supprimer cet audit de l’historique local ?',
        type: 'question',
        buttons: ['Annuler', 'Supprimer'],
        cancelId: 0,
        defaultId: 0,
      })
      if (response === 1) {
        history.remove(id)
        forgetGoogle(win!, id)
      }
      return history.list()
    },
    stop: () => task?.abort(),
    providers,
    modelCatalog,
    pending: () => pending(checkpoint),
    discard: () =>
      exclusive(async () => {
        if (!pending(checkpoint)) return true
        const { response } = await dialog.showMessageBox(win!, {
          message: 'Supprimer la progression du crawl en pause ?',
          detail: 'Les audits terminés resteront disponibles.',
          type: 'question',
          buttons: ['Annuler', 'Supprimer'],
          cancelId: 0,
          defaultId: 0,
        })
        if (response !== 1) return false
        await clearCheckpoint(checkpoint)
        return true
      }),
    resume: () =>
      exclusive(async (signal) => {
        const active = pending(checkpoint)
        if (!active) throw new Error('Aucun crawl à reprendre.')
        // Le worker retrouve le serveur dans la progression.
        const { seed, limit, javascript, sitemap, resources } = active
        return run(seed, limit, { javascript, sitemap, resources }, signal)
      }),
    scan: (seed: string, limit: number, config: ScanConfig) =>
      exclusive(async (signal) => {
        if (pending(checkpoint))
          throw new Error('Reprends ou supprime le crawl en pause avant de lancer une autre visite.')
        return run(seed, limit, config, signal)
      }),
    ask: (id: number, question: string, mode: Mode, model: string = '', effort: string = '') =>
      exclusive(async (signal) => {
        const { data } = await snapshot(id)
        return answerQuestion(
          {
            data,
            signal,
            previous: async () => {
              const { seed, javascript, server, pages } = data
              const prior =
                id === 0 ? -1 : history.baseline(seed, !!javascript, id, server?.origin, pages.length)
              if (prior === undefined) return
              return { id: prior, data: prior === -1 ? await previous : history.read(prior) }
            },
            google: googleForChat(googleReport(win!, id), question),
          },
          question,
          mode,
          model,
          effort,
        )
      }),
    async export(id: number) {
      const { data } = await snapshot(id)
      return saveText(
        'sillage-' + new URL(data.seed).hostname + '-' + id,
        'json',
        JSON.stringify(data, null, 2),
      )
    },
  }
  for (const [channel, handler] of Object.entries(commands)) {
    ipcMain.handle(channel, (event, ...args) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== url
      ) {
        throw new Error('Origine non autorisée.')
      }
      return Reflect.apply(handler, undefined, args)
    })
  }
}
function createWindow() {
  win = new BrowserWindow({
    width: 1370,
    height: 865,
    minWidth: 1080,
    minHeight: 680,
    title: 'Sillage',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 23 },
    backgroundColor: '#141211',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('closed', () => {
    win = null
    task?.abort()
  })
  void win.loadURL(url)
}
if (!app.requestSingleInstanceLock()) app.quit()
else
  app.whenReady().then(async () => {
    app.on('second-instance', () => {
      if (win?.isMinimized()) win.restore()
      win?.focus()
    })
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    )
    session.defaultSession.setPermissionCheckHandler(() => false)
    history = new History(join(app.getPath('userData'), 'sillage.sqlite'))
    await clearCheckpoint(join(app.getPath('userData'), 'automatique.sqlite'))
    schedules = new Schedules(join(app.getPath('userData'), 'planification.sqlite'))
    register()
    createWindow()
    app.on('activate', () => {
      if (!win) createWindow()
    })
  })
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  task?.abort()
  exiting = true
  schedules?.close()
  history?.close()
})
