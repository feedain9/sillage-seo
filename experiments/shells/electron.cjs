const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')

app.setName('Sillage Shell Bench')
app.commandLine.appendSwitch('disable-background-networking')
app.whenReady().then(() => {
  const win = new BrowserWindow({
    title: 'Sillage · Banc d’essai',
    width: 1370,
    height: 865,
    useContentSize: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: false,
      // The window is opened without taking focus. Keep both frame callbacks running.
      backgroundThrottling: false,
      partition: 'shell-bench',
    },
  })
  const page = win.webContents
  page.once('did-fail-load', () => app.exit(1))
  page.once('render-process-gone', () => app.exit(1))
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  page.on('will-navigate', (event) => event.preventDefault())
  page.session.webRequest.onBeforeRequest((request, done) => {
    done({ cancel: !request.url.startsWith('file://') })
  })
  page.on('page-title-updated', (_, title) => {
    if (title === 'SILLAGE_BENCH_READY') {
      console.log('SILLAGE_BENCH_READY')
      app.quit()
    }
  })
  win.showInactive()
  void win.loadFile(join(__dirname, 'web/index.html'))
})
