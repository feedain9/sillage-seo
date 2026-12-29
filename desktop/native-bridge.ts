import type { ScheduleAction, Visit } from '../src/schedule.ts'
import type { Bridge } from './bridge.ts'

// Tauri injects this API into the single, local webview before loading the bundle.
declare global {
  interface Window {
    __TAURI__: { core: { invoke<T>(name: string, request: object): Promise<T> } }
  }
}
function invoke<T>(op: string, ...args: unknown[]) {
  return window.__TAURI__.core.invoke<T>('sillage', { op, args })
}
type Progress = (total: number, url: string) => void
const listeners = new Set<Progress>()
async function visit(op: 'scan' | 'resume', ...args: unknown[]) {
  let polling = false
  const timer = setInterval(async () => {
    if (polling) return
    polling = true
    try {
      const info = await invoke<{ total: number; url: string } | null>('progress')
      if (info) for (const listener of listeners) listener(info.total, info.url)
    } catch {
      /* The scan itself returns any failure. */
    } finally {
      polling = false
    }
  }, 200)
  try {
    return await invoke<Awaited<ReturnType<Bridge['scan']>>>(op, ...args)
  } finally {
    clearInterval(timer)
  }
}

// Rust ne prévient pas la fenêtre. Elle relit les visites, et ne redessine que si elles ont changé.
const watching = new Set<() => void>()
const schedule = (input?: ScheduleAction) => invoke<Visit[]>('schedule', ...(input ? [input] : []))
let known = ''
async function look() {
  if (document.hidden || !watching.size) return
  const seen = await schedule().then(JSON.stringify, String)
  if (seen === known) return
  known = seen
  for (const tell of watching) tell()
}
setInterval(look, 2000)
document.addEventListener('visibilitychange', look)

const catalogs = new Map<string, { time: number; promise: ReturnType<Bridge['modelCatalog']> }>()
const native: Bridge = {
  native: true,
  importHistory: () => invoke('importHistory'),
  list: () => invoke('list'),
  modes: (seed) => invoke('modes', seed),
  open: (id) => invoke('open', id),
  pending: () => invoke('pending'),
  scan: (...args) => visit('scan', ...args),
  resume: (login) => visit('resume', login),
  stop: () => invoke('stop'),
  progress: (fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  discard: () => invoke('discard'),
  remove: (id) => invoke('remove', id),
  export: (id) => invoke('export', id),
  providers: () => invoke('providers'),
  modelCatalog: (id, refresh) => {
    const cache = catalogs.get(id)
    if (!refresh && cache && Date.now() - cache.time < 300000) return cache.promise
    const promise = invoke<Awaited<ReturnType<Bridge['modelCatalog']>>>('modelCatalog', id)
    catalogs.set(id, { time: Date.now(), promise })
    void promise.catch(() => {
      if (catalogs.get(id)?.promise === promise) catalogs.delete(id)
    })
    return promise
  },
  ollamaModels: () => invoke('ollamaModels'),
  ask: (...args) => invoke('ask', ...args),
  measures: (...args) => invoke('measures', ...args),
  evolution: (...args) => invoke('evolution', ...args),
  triage: (...args) => invoke('triage', ...args),
  differences: (...args) => invoke('differences', ...args),
  saveReportFile: (...args) => invoke('saveReportFile', ...args),
  saveRule: (rule) => invoke('saveRule', rule),
  loadRule: () => invoke('loadRule'),
  saveReport: (...args) => invoke('saveReport', ...args),
  mcpPaths: () => invoke('mcpPaths'),
  schedule,
  onSchedule: (tell) => {
    watching.add(tell)
    return () => watching.delete(tell)
  },
  google: (...args) => invoke('google', ...args),
  googleReport: (id) => invoke('googleReport', id),
}
Object.defineProperty(window, 'sillage', { value: Object.freeze(native) })
document.documentElement.dataset.runtime = 'tauri'
