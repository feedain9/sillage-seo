import { google, googleReport, forgetGoogle } from './google-main.ts'
import { googleForChat } from '../src/google-chat.ts'
import type { GoogleBridge } from '../src/google-types.ts'
import { reportHtml, type ReportOptions } from '../src/report.ts'
import { writeReport } from './print.ts'
import { ollamaModels } from '../src/ollama.ts'
import { alertTitle, outcome } from '../src/outcome.ts'
import { Schedules, type Alert, type Job, type ScheduleAction } from '../src/schedule.ts'
import { app, BrowserWindow, dialog, ipcMain, net, Notification, session } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { demo, demoBefore } from '../src/demo.ts'
import { checks, maxRuleBytes, parseRule, type Check } from '../src/contracts.ts'
import { compare } from '../src/compare.ts'
import { evolution, evolve } from '../src/evolution.ts'
import { exportComparison } from '../src/exports.ts'
import { measure, type Measure } from '../src/measure.ts'
import { writePrivate } from '../src/private-file.ts'
import { History } from '../src/history.ts'
import { answerQuestion } from '../src/chat.ts'
import { clearCheckpoint, pending } from '../src/checkpoint.ts'
import { runScan } from './runner.ts'
import { providers, modelCatalog } from '../src/providers.ts'
import { scopeOptions } from '../src/scope.ts'
import { parseTriage } from '../src/triage.ts'
import { readTriage, storedTriage, triagePath, writeTriage } from '../src/triage-store.ts'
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

/** La démonstration a son propre audit d’avant, qui porte le numéro -1. */
const read = async (id: number) => (id === -1 ? previous : (await snapshot(id)).data)
async function both(pair: Pair) {
  const demo = pair?.a === -1 && pair.b === 0
  if (!demo && (!pair || pair.a <= 0 || pair.b <= pair.a))
    throw new Error('Choisis deux audits dans l’ordre chronologique.')
  return [await read(pair.a), await read(pair.b)] as const
}
async function differences(pair: Pair, check: Check) {
  if (typeof check !== 'string' || !Object.hasOwn(checks, check)) throw new Error('Contrôle inconnu.')
  return compare(...(await both(pair)), check)
}
async function measures(ids: number[], chosen?: unknown) {
  const triage = parseTriage(chosen)
  const found: (Measure | null)[] = []
  for (const id of ids) {
    // La fenêtre répond entre deux gros audits. Un audit supprimé manque seulement à la courbe.
    await new Promise((resolve) => setImmediate(resolve))
    const crawl = await read(id).catch(() => null)
    found.push(crawl && measure(crawl, triage))
  }
  return found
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
  const sorted = triagePath(historyPath)
  const run = (seed: string, limit: number, config: ScanConfig, signal: AbortSignal) => {
    if (
      typeof seed !== 'string' ||
      seed.length > 4096 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 10000 ||
      typeof config?.javascript !== 'boolean' ||
      [config.sitemap, config.server, config.login].some(
        (value) => value !== undefined && (typeof value !== 'string' || value.length > 4096),
      ) ||
      [config.resources, config.external, config.mobile].some(
        (value) => value !== undefined && typeof value !== 'boolean',
      )
    )
      throw new Error('Paramètres invalides.')
    const { javascript, sitemap, resources, external, mobile, server, login } = config
    const scope = scopeOptions(config.scope)
    const chosen = { javascript, sitemap, scope, resources, external, mobile, server, login }
    return runScan({ ...chosen, seed, limit, checkpoint, historyPath }, signal, (total, url) =>
      win?.webContents.send('progress', total, url),
    )
  }
  let told = 0
  let done = 0
  const changed = () => {
    told = Date.now()
    win?.webContents.send('schedule-update')
  }
  /** Prévenir la personne si elle fait autre chose. Un même problème ne se répète pas chaque jour. */
  const tell = (job: Job, known?: Alert) => {
    if (!job.alert || job.alert.text === known?.text || win?.isFocused()) return
    const notification = new Notification({ title: alertTitle(job), body: job.alert.text })
    notification.on('click', () => win?.show())
    notification.show()
  }
  const launch = (id: number) =>
    exclusive(async (signal) => {
      const { seed, limit, javascript, sitemap, resources, external, mobile, scope, alert } =
        schedules.claim(id)
      const chosen = { seed, limit, javascript, sitemap, resources, external, mobile, scope }
      done = 0
      changed()
      const auto = join(app.getPath('userData'), 'automatique.sqlite')
      try {
        await clearCheckpoint(auto)
        const { id: saved, data } = await runScan(
          { ...chosen, checkpoint: auto, historyPath, planned: true },
          signal,
          (total) => {
            done = total
            if (Date.now() - told > 2000) changed()
          },
        )
        if (exiting) return
        const wanted = alert?.pair?.a
        let before: number | undefined
        const reference = () => {
          const kept = history.list().find((entry) => entry.id === wanted)
          before = kept?.id ?? history.baseline(data.seed, data, saved, undefined, data.pages.length)
          return before === undefined ? undefined : history.read(before)
        }
        const triage = () => readTriage(sorted, data.seed)
        const { alert: text, ...summary } = outcome(data, reference, triage)
        // Comparé à un autre audit, celui-ci ne dit rien du problème déjà signalé.
        if (wanted !== undefined && before !== wanted) summary.uncertain = true
        const pair = before === undefined ? undefined : { a: before, b: saved }
        const found = text === undefined ? undefined : { text, pair }
        tell(schedules.finish(id, { ...summary, auditId: saved, alert: found }), alert)
      } catch (error) {
        if (exiting) return
        const text = error instanceof Error ? error.message : 'Échec du crawl.'
        const failed = { message: text, alert: { text } }
        const stopped = { message: 'Visite arrêtée.' }
        tell(schedules.finish(id, signal.aborted ? stopped : failed), alert)
      } finally {
        try {
          await clearCheckpoint(auto)
        } finally {
          if (!exiting) changed()
        }
      }
    })
  const tick = () => {
    // Sans réseau, l’échéance attend. Elle ne se perd pas dans un échec.
    if (!win || exiting || task || !net.isOnline()) return
    try {
      schedules.recover()
      const due = schedules.due()
      if (due) void launch(due.id).catch(() => {})
    } catch {
      // Base occupée ou disque plein. La prochaine vérification réessaiera.
    }
  }
  setTimeout(tick, 2000).unref()
  setInterval(tick, 30000).unref()
  const commands = {
    schedule: async (input?: ScheduleAction) => {
      if (input?.action === 'run') {
        // La visite continue sans cette demande. Un refus, lui, est immédiat.
        await Promise.race([launch(input.id), new Promise((resolve) => setImmediate(resolve))])
      } else if (input?.action === 'stop') {
        if (schedules.list().some((job) => job.id === input.id && job.state === 'running'))
          task?.abort()
      } else if (input !== undefined) schedules.update(input)
      if (input) changed()
      return schedules.visits().map((job) => (job.state === 'running' ? { ...job, read: done } : job))
    },
    mcpPaths: () => ({
      server: app.isPackaged
        ? join(process.resourcesPath, 'sillage-mcp.cjs')
        : join(__dirname, '..', 'sillage-mcp.cjs'),
      history: historyPath,
    }),
    google: (...args: Parameters<GoogleBridge['google']>) =>
      google(win!, async (id) => (await snapshot(id)).data, ...args),
    googleReport: (id: number) => googleReport(win!, id),
    saveReportFile: async (
      id: number,
      options: ReportOptions,
      format: 'html' | 'pdf',
      triage?: unknown,
    ) => {
      const { data } = await snapshot(id)
      return writeReport(win!, reportHtml(data, options, parseTriage(triage)), format)
    },
    triage: (seed: string, next?: unknown) =>
      next === undefined ? storedTriage(sorted, seed) : writeTriage(sorted, seed, next),
    ollamaModels: () => ollamaModels().catch(() => []),
    list: () => history.list(),
    modes: (seed: string) => history.modes(seed),
    open: snapshot,
    measures,
    evolution: async (pair: Pair, triage?: unknown) =>
      evolution(evolve(...(await both(pair)), parseTriage(triage))),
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
    resume: (login?: string) =>
      exclusive(async (signal) => {
        const active = pending(checkpoint)
        if (!active) throw new Error('Aucun crawl à reprendre.')
        // Le worker retrouve le serveur dans la progression.
        const { seed, limit, server: _, login: locked, ...config } = active
        if (locked && !login)
          throw new Error('Ce crawl a besoin de l’identifiant et du mot de passe du site.')
        return run(seed, limit, { ...config, login: locked && login }, signal)
      }),
    scan: (seed: string, limit: number, config: ScanConfig) =>
      exclusive(async (signal) => {
        if (pending(checkpoint))
          throw new Error('Reprends ou supprime le crawl en pause avant de lancer une autre visite.')
        return run(seed, limit, config, signal)
      }),
    ask: (
      id: number,
      question: string,
      mode: Mode,
      model: string = '',
      effort: string = '',
      triage?: unknown,
    ) =>
      exclusive(async (signal) => {
        const { data } = await snapshot(id)
        return answerQuestion(
          {
            data,
            signal,
            previous: async () => {
              const { seed, server, pages } = data
              const prior =
                id === 0 ? -1 : history.baseline(seed, data, id, server?.origin, pages.length)
              if (prior === undefined) return
              return { id: prior, data: prior === -1 ? await previous : history.read(prior) }
            },
            google: googleForChat(data, googleReport(win!, id), question),
            triage: parseTriage(triage),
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
