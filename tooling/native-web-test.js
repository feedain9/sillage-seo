// Compiled into a separate test build only, with an isolated webview and simulated transport.
window.addEventListener('error', (e) => {
  document.title = 'SILLAGE_TEST_ERROR ' + e.message
})
window.addEventListener('unhandledrejection', (e) => {
  document.title = 'SILLAGE_TEST_ERROR ' + e.reason
})
localStorage.setItem('sillage.assistant', 'local')
window.addEventListener('DOMContentLoaded', async () => {
  const api = window.sillage
  const check = (ok, name) => {
    if (!ok) throw new Error(name)
  }
  async function wait(fn, name) {
    for (let i = 0; i < 200; i++) {
      if (fn()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(name)
  }
  try {
    await wait(
      () => document.querySelectorAll('button.row').length === 24,
      '24 lignes absentes ' + document.querySelector('.notice')?.innerText,
    )
    check(document.querySelector('.modelTrigger')?.textContent.includes('Analyse locale'), 'mode local')
    const demo = await api.open(0)
    check(demo.report.duplicates.length > 0 && demo.report.loops.length, 'analyse de démo')
    check((await api.ask(0, 'Montre les 301', 'local')).count === 2, 'chat local')
    check(
      (await api.ask(0, 'Quels liens vers des 404 sont nouveaux ?', 'local')).focus.baseline === -1,
      'comparaison',
    )
    const scan = await api.scan('https://sillage.test/', 20, { javascript: false })
    check(scan.data.pages.length === 3 && scan.report.duplicates.length === 1, 'analyse du crawl')
    check((await api.list()).length === 1 && !(await api.pending()), 'historique')
    check((await api.open(scan.id)).data.pages[2].status === 404, 'lecture')
    check(
      (await api.ask(scan.id, 'Quelles pages pointent vers des 404 ?', 'local')).count === 1,
      'liens',
    )
    const next = await api.scan('https://sillage.test/', 20, { javascript: false })
    check(
      (await api.differences({ a: scan.id, b: next.id }, 'links404')).rows.length === 1,
      'comparaison après stockage',
    )
    check(
      (await api.ask(next.id, 'Quels liens vers des 404 sont nouveaux ?', 'local')).focus.baseline ===
        scan.id,
      'référence stockée',
    )
    let denied = false
    try {
      await api.scan('http://127.0.0.1/', 20, { javascript: false })
    } catch {
      denied = true
    }
    check(denied, 'filtrage d’adresse')
    let progress = 0
    const off = api.progress((n) => {
      progress = n
    })
    const pause = api.scan('https://pause.test/', 20, { javascript: false }).then(
      () => '',
      (err) => String(err),
    )
    await wait(() => progress === 1, 'progression')
    await api.stop()
    off()
    check((await pause).includes('Crawl suspendu.'), 'mise en pause')
    check((await api.pending()).total === 1, 'point de reprise')
    const last = await api.resume()
    check(last.data.pages.length === 3 && !(await api.pending()), 'reprise native')
    document.title = 'SILLAGE_TEST_OK'
  } catch (e) {
    document.title = 'SILLAGE_TEST_ERROR ' + String(e).slice(0, 200)
  }
})
