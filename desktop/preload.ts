import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './bridge.ts'
const bridge: Bridge = {
  google: (id, command) => ipcRenderer.invoke('google', id, command),
  saveReportFile: (id, options, format) => ipcRenderer.invoke('saveReportFile', id, options, format),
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
  rendered: (seed) => ipcRenderer.invoke('rendered', seed),
  open: (id) => ipcRenderer.invoke('open', id),
  differences: (pair, check) => ipcRenderer.invoke('differences', pair, check),
  saveRule: (rule) => ipcRenderer.invoke('saveRule', rule),
  loadRule: () => ipcRenderer.invoke('loadRule'),
  saveReport: (pair, rule, format, redact) =>
    ipcRenderer.invoke('saveReport', pair, rule, format, redact),
  remove: (id) => ipcRenderer.invoke('remove', id),
  pending: () => ipcRenderer.invoke('pending'),
  discard: () => ipcRenderer.invoke('discard'),
  resume: () => ipcRenderer.invoke('resume'),
  scan: (seed, limit, config) => ipcRenderer.invoke('scan', seed, limit, config),
  stop: () => ipcRenderer.invoke('stop'),
  providers: () => ipcRenderer.invoke('providers'),
  modelCatalog: (id, refresh) => ipcRenderer.invoke('modelCatalog', id, refresh),
  ask: (id, question, mode, model, effort) =>
    ipcRenderer.invoke('ask', id, question, mode, model, effort),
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
