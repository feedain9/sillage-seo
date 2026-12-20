import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeFile, readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { demo, demoBefore } from '../src/demo.ts'
import { checks, maxRuleBytes, parseRule, type Check } from '../src/contracts.ts'
import { compare } from '../src/compare.ts'
import { exportComparison } from '../src/exports.ts'
import { History } from '../src/history.ts'
import { answer, promptFor } from '../src/audit.ts'
import {
  comparisonAnswer,
  comparisonIntent,
  comparisonPrompt,
  type ChatReply,
} from '../src/comparison-chat.ts'
import { pending } from '../src/checkpoint.ts'
import { insightAnswer, insightPrompt } from '../src/insight-chat.ts'
import { clearCheckpoint, runScan } from './runner.ts'
import { providers, askAgent } from '../src/providers.ts'
import type { Mode, Pair, ScanConfig } from './bridge.ts'

process.env.PATH = [
  join(homedir(), '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  process.env.PATH,
].join(':')
const url = pathToFileURL(join(__dirname, 'index.html')).href
let win: BrowserWindow | null = null
let task: AbortController | undefined
let history: History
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
  await writeFile(filePath, contents, { mode: 0o600 })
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
      (config.sitemap !== undefined &&
        (typeof config.sitemap !== 'string' || config.sitemap.length > 4096))
    )
      throw new Error('Paramètres invalides.')
    return runScan(
      { seed, limit, javascript: config.javascript, sitemap: config.sitemap, checkpoint, historyPath },
      signal,
      (total, url) => win?.webContents.send('progress', total, url),
    )
  }
  const commands = {
    list: () => history.list(),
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
      if (response === 1) history.remove(id)
      return history.list()
    },
    stop: () => task?.abort(),
    providers,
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
        return run(active.seed, active.limit, active, signal)
      }),
    scan: (seed: string, limit: number, config: ScanConfig) =>
      exclusive(async (signal) => {
        if (pending(checkpoint))
          throw new Error('Reprends ou supprime le crawl en pause avant de lancer une autre visite.')
        return run(seed, limit, config, signal)
      }),
    ask: (id: number, question: string, mode: Mode) =>
      exclusive(async (signal) => {
        if (typeof question !== 'string' || !question.trim() || question.length > 1500)
          throw new Error('Question invalide.')
        const { data } = await snapshot(id)
        let result: ChatReply = insightAnswer(data, question) ?? answer(data, question)
        const focus = comparisonIntent(question, result.filter)
        let comparison
        if (focus) {
          const baseline =
            id === 0 ? -1 : history.list().find((e) => e.id < id && e.seed === data.seed)?.id
          if (baseline === undefined)
            return {
              ...result,
              focus,
              text: 'Il manque un crawl antérieur pour cette adresse. Relance le crawl depuis la même URL, puis compare les résultats.',
            }
          comparison = compare(
            baseline === -1 ? await previous : history.read(baseline),
            data,
            focus.check,
          )
          result = comparisonAnswer(comparison, { ...focus, baseline }, result)
        }
        if (mode === 'local') return result
        if (mode !== 'claude' && mode !== 'codex') throw new Error('Assistant inconnu.')
        const name = mode === 'codex' ? 'Codex' : 'Claude Code'
        const prompt = result.map
          ? insightPrompt(result.text, question)
          : comparison
            ? comparisonPrompt(comparison, question)
            : promptFor(data, question)
        const { response } = await dialog.showMessageBox(win!, {
          type: 'question',
          message: 'Envoyer la question et les compteurs à ' + name + ' ?',
          detail:
            'La connexion du logiciel installé sera utilisée. Cet envoi peut consommer ton quota. Vérifie le contenu transmis.\n\n' +
            prompt,
          buttons: ['Annuler', 'Envoyer'],
          defaultId: 0,
          cancelId: 0,
        })
        if (response !== 1) throw new Error('Envoi annulé.')
        return { ...result, explanation: await askAgent(mode, prompt, signal) }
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
    backgroundColor: '#ffffff',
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
  app.whenReady().then(() => {
    app.on('second-instance', () => {
      if (win?.isMinimized()) win.restore()
      win?.focus()
    })
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    )
    session.defaultSession.setPermissionCheckHandler(() => false)
    history = new History(join(app.getPath('userData'), 'sillage.sqlite'))
    register()
    createWindow()
    app.on('activate', () => {
      if (!win) createWindow()
    })
  })
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  task?.abort()
  history?.close()
})
