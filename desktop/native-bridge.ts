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
async function scan(...args: unknown[]) {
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
    return await invoke<Awaited<ReturnType<Bridge['scan']>>>(args.length ? 'scan' : 'resume', ...args)
  } finally {
    clearInterval(timer)
  }
}

const catalogs = new Map<string, { time: number; promise: ReturnType<Bridge['modelCatalog']> }>()
const native: Bridge = {
  native: true,
  importHistory: () => invoke('importHistory'),
  list: () => invoke('list'),
  open: (id) => invoke('open', id),
  pending: () => invoke('pending'),
  scan,
  resume: () => scan(),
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
  differences: (...args) => invoke('differences', ...args),
  saveReportFile: (...args) => invoke('saveReportFile', ...args),
  saveRule: (rule) => invoke('saveRule', rule),
  loadRule: () => invoke('loadRule'),
  saveReport: (...args) => invoke('saveReport', ...args),
  mcpPaths: () => invoke('mcpPaths'),
  schedule: async (input) => {
    if (input) throw new Error('Planification disponible dans Sillage classique.')
    return []
  },
  onSchedule: () => () => {},
  google: async () => {
    throw new Error('Connecteurs Google disponibles dans Sillage classique.')
  },
}
Object.defineProperty(window, 'sillage', { value: Object.freeze(native) })
document.documentElement.dataset.runtime = 'tauri'
