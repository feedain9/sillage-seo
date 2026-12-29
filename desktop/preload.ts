import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './bridge.ts'
const bridge: Bridge = {
  google: (id, command) => ipcRenderer.invoke('google', id, command),
  googleReport: (id) => ipcRenderer.invoke('googleReport', id),
  saveReportFile: (...args) => ipcRenderer.invoke('saveReportFile', ...args),
  triage: (...args) => ipcRenderer.invoke('triage', ...args),
  schedule: (action) => ipcRenderer.invoke('schedule', action),
  onSchedule(cb) {
    const listener = () => cb()
    ipcRenderer.on('schedule-update', listener)
    return () => {
      ipcRenderer.removeListener('schedule-update', listener)
    }
  },
  mcpPaths: () => ipcRenderer.invoke('mcpPaths'),
  ollamaModels: () => ipcRenderer.invoke('ollamaModels'),
  list: () => ipcRenderer.invoke('list'),
  modes: (seed) => ipcRenderer.invoke('modes', seed),
  open: (id) => ipcRenderer.invoke('open', id),
  measures: (...args) => ipcRenderer.invoke('measures', ...args),
  evolution: (...args) => ipcRenderer.invoke('evolution', ...args),
  differences: (pair, check) => ipcRenderer.invoke('differences', pair, check),
  saveRule: (rule) => ipcRenderer.invoke('saveRule', rule),
  loadRule: () => ipcRenderer.invoke('loadRule'),
  saveReport: (pair, rule, format, redact) =>
    ipcRenderer.invoke('saveReport', pair, rule, format, redact),
  remove: (id) => ipcRenderer.invoke('remove', id),
  pending: () => ipcRenderer.invoke('pending'),
  discard: () => ipcRenderer.invoke('discard'),
  resume: (login) => ipcRenderer.invoke('resume', login),
  scan: (seed, limit, config) => ipcRenderer.invoke('scan', seed, limit, config),
  stop: () => ipcRenderer.invoke('stop'),
  providers: () => ipcRenderer.invoke('providers'),
  modelCatalog: (id, refresh) => ipcRenderer.invoke('modelCatalog', id, refresh),
  ask: (...args) => ipcRenderer.invoke('ask', ...args),
  export: (id) => ipcRenderer.invoke('export', id),
  progress(cb) {
    const listener = (_event: unknown, total: number, url: string) => cb(total, url)
    ipcRenderer.on('progress', listener)
    return () => {
      ipcRenderer.removeListener('progress', listener)
    }
  },
}
contextBridge.exposeInMainWorld('sillage', bridge)
