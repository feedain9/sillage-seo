import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { renderPage } from '../desktop/render.ts'
import { renderCases } from './render-cases.ts'

const names = (port: number) =>
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'secure',
    secureDnsServers: [`https://127.0.0.1:${port}/dns-query`],
  })

app.on('window-all-closed', () => {})
app
  .whenReady()
  .then(async () => {
    for (const check of Object.values(renderCases)) {
      await check(renderPage, new AbortController().signal, names)
      assert.equal(BrowserWindow.getAllWindows().length, 0)
    }
    console.log('OK · rendu Chromium · ' + Object.keys(renderCases).join(', '))
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
