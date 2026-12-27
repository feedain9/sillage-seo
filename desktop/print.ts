import { BrowserWindow, dialog, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writePrivate } from '../src/private-file.ts'

async function pdf(html: string) {
  const dir = await mkdtemp(join(tmpdir(), 'sillage-pdf-'))
  let view: BrowserWindow | undefined
  try {
    const path = join(dir, 'rapport.html')
    await writeFile(path, html, { mode: 0o600 })
    const url = pathToFileURL(path).href
    const isolated = session.fromPartition('print-' + randomUUID(), { cache: false })
    isolated.webRequest.onBeforeRequest((req, done) =>
      done({ cancel: req.url !== url || req.resourceType !== 'mainFrame' }),
    )
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_w, _p, done) => done(false))
    view = new BrowserWindow({
      show: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        javascript: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await view.loadURL(url)
    return await view.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
    })
  } finally {
    view?.destroy()
    await rm(dir, { recursive: true, force: true })
  }
}
export async function writeReport(win: BrowserWindow, html: string, format: 'html' | 'pdf') {
  if (format !== 'html' && format !== 'pdf') throw new Error('Format de rapport invalide.')
  const { filePath, canceled } = await dialog.showSaveDialog(win, {
    defaultPath: 'sillage-rapport.' + format,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  })
  if (canceled || !filePath) return false
  await writePrivate(filePath, format === 'pdf' ? await pdf(html) : html)
  return true
}
