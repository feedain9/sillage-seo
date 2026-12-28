// Compiled into a separate test build only, with an isolated webview and simulated transport.
window.addEventListener('error', (e) => {
  document.title = 'SILLAGE_TEST_ERROR ' + e.message
})
window.addEventListener('unhandledrejection', (e) => {
  document.title = 'SILLAGE_TEST_ERROR ' + e.reason
})
localStorage.setItem('sillage.assistant', 'local')
// Tapée dès que le champ existe, avant le premier audit, l’adresse doit rester en place.
const address = () => document.querySelector('[aria-label="Adresse du site"]')
new MutationObserver((_, observer) => {
  if (!address()) return
  observer.disconnect()
  address().focus()
  document.execCommand('insertText', false, 'exemple.test')
}).observe(document, { childList: true, subtree: true })
window.addEventListener('DOMContentLoaded', async () => {
  const api = window.sillage
  const check = (ok, name) => {
    if (!ok) throw new Error(name)
  }
  // Dans une fenêtre cachée, macOS ne réveille les minuteurs qu’une fois par seconde. Un changement
  // de la page relance donc la vérification sans les attendre.
  async function wait(fn, name) {
    const end = Date.now() + 20000
    while (!fn()) {
      if (Date.now() > end) throw new Error(name)
      await new Promise((resolve) => {
        const observer = new MutationObserver(resolve)
        const everything = { subtree: true, childList: true, attributes: true, characterData: true }
        observer.observe(document, everything)
        setTimeout(() => {
          observer.disconnect()
          resolve()
        }, 50)
      })
    }
  }
  // Les services de Google et les boîtes de dialogue sont simulés. Voir google-fake.cjs et fixture.rs.
  async function measures() {
    const dialogs = (...args) => window.__TAURI__.core.invoke('sillage', { op: 'pilot', args })
    const failure = (promise) => promise.then(() => '', String)
    const site = 'https://www.atelier.example/'
    const { id } = await api.scan(site, 20, { javascript: false })
    const google = (action, more) => api.google(id, { action, ...more })
    const period = { start: '2026-11-01', end: '2026-11-28' }
    const request = { ...period, gsc: site, ga4: '123456789', pages: [0], device: 'both' }
    const send = () => google('run', { request })
    check((await failure(send())).includes('Importe un accès Google'), 'Google · accès exigé')
    check((await google('auth')).message === 'Import annulé.', 'Google · import annulé')
    await dialogs('file', 'jeton.txt')
    const ready = await google('auth')
    check(ready.credential === 'token', 'Google · accès importé')
    check(!JSON.stringify(ready).includes('jeton-fictif'), 'Google · accès rendu à la fenêtre')
    check((await send()).message === 'Envoi annulé.', 'Google · envoi refusé')
    await dialogs('events')
    await dialogs('answer', 'Envoyer à Google')
    const { message, report } = await send()
    const { clicks, sessions, mobile, desktop } = report.rows[0]
    check(message === 'Mesures reçues.', 'Google · ' + message + report.errors)
    check(
      [clicks, sessions, mobile.score, desktop.score].join() === '40,75,62,91',
      'Google · mesures rapprochées',
    )
    const [{ detail }] = await dialogs('events')
    check(detail.includes(site) && detail.includes('123456789'), 'Google · demandes confirmées')
    const { evidence } = await api.ask(id, 'Quelles pages ont le plus de sessions GA4 ?', 'local')
    check(evidence.urls.join() === site, 'Google · mesures dans le chat')
    await dialogs('answer', 'Envoyer à Google')
    const running = send()
    while (!(await dialogs('events')).length);
    check((await failure(google('clear'))).includes('déjà en cours'), 'Google · une seule opération')
    await google('cancel')
    const stopped = await running
    check(stopped.message.startsWith('Analyse interrompue.'), 'Google · arrêt')
    check(stopped.report.rows[0].mobile.score === 62, 'Google · mesures gardées après un arrêt')
    const kept = await google('status')
    check(kept.credential === 'token' && !kept.message, 'Google · accès gardé après un arrêt')
    // La personne quitte le panneau juste après son clic. La question n’a plus à s’ouvrir.
    let over = false
    const left = send().finally(() => (over = true))
    while (!over) await google('cancel')
    check((await left).message.startsWith('Analyse interrompue.'), 'Google · panneau quitté')
    check(!(await dialogs('events')).length, 'Google · question posée après un arrêt')
    await api.google(0, { action: 'status' })
    const forgotten = await google('status')
    check(forgotten.credential === 'none' && !forgotten.report.gsc, 'Google · accès oublié')
    // Supprimer l’audit emporte sa session. Un prochain audit pourrait reprendre son numéro.
    await dialogs('file', 'jeton.txt')
    await google('auth')
    const saved = (entries) => entries.some((entry) => entry.id === id)
    check(saved(await api.remove(id)), 'suppression refusée')
    check((await google('status')).credential === 'token', 'Google · accès gardé après un refus')
    await dialogs('answer', 'Supprimer')
    check(!saved(await api.remove(id)), 'suppression')
    check(await failure(google('status')), 'Google · session gardée après la suppression')
  }
  try {
    await wait(
      () => document.querySelectorAll('button.row').length === 24,
      '24 lignes absentes ' + document.querySelector('.notice')?.innerText,
    )
    check(document.querySelector('.modelTrigger')?.textContent.includes('Analyse locale'), 'mode local')
    check(address().value === 'exemple.test', 'adresse saisie perdue')
    async function click(label) {
      const match = () =>
        [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
      await wait(match, label)
      match().click()
    }
    await click('Outils')
    await click('Audit technique')
    await wait(() => document.querySelectorAll('.auditControl').length === 124, 'catalogue technique')
    document.querySelector('.auditControl button').click()
    await wait(() => document.querySelectorAll('.proofItem').length === 4, 'preuves de liens cassés')
    check(
      document.querySelector('.auditProofs details').textContent.includes('broken_link'),
      'consigne MCP',
    )
    const escape = () =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    escape()
    await wait(() => !document.querySelector('.auditProofs'), 'Échap · contrôle replié')
    check(document.querySelector('.auditControl'), 'Échap · un seul niveau par appui')
    // La démonstration de Google se calcule sur le Mac. build-native.mjs relit cet export.
    await click('Google')
    const google = () => document.querySelector('.googlePanel')
    await wait(() => google()?.querySelectorAll('tbody tr').length === 24, 'démonstration de Google')
    check(google().textContent.includes('Données fictives'), 'Google · données annoncées fictives')
    await click('JSON')
    await wait(
      () => google().textContent.includes('Mesures Google exportées en JSON.'),
      'export Google',
    )
    await click('Serveur MCP')
    await click('Paradev')
    await wait(
      () =>
        document.querySelector('.mcpManual code')?.textContent.includes('pdev mcp add sillage') &&
        document.querySelector('.connectorRow code').textContent.endsWith(' install'),
      'Paradev',
    )
    escape()
    await wait(() => document.activeElement.textContent.trim() === 'Outils', 'Échap · clavier rendu')
    const client = () => document.querySelector('[placeholder="Nom du client"]')
    await click('Outils')
    await click('Rapports')
    await wait(client, 'rapport')
    client().focus()
    document.execCommand('insertText', false, 'Client fictif')
    client().blur()
    escape()
    await wait(() => !client(), 'Échap · rapport fermé')
    await click('Outils')
    await click('Rapports')
    await wait(() => client()?.value === 'Client fictif', 'saisie du rapport perdue')
    await click('Retour au crawl')
    // La case du rendu se retrouve dans la barre d’adresse.
    document.querySelector('[title^="Options du crawl"]').click()
    const rendering = () => document.querySelector('dialog #js')
    await wait(rendering, 'option du rendu JavaScript')
    rendering().click()
    await click('Appliquer')
    await wait(
      () => document.querySelector('[title^="Options du crawl"]').textContent.includes('JS'),
      'rendu JavaScript retenu',
    )
    const demo = await api.open(0)
    check(demo.report.duplicates.length > 0 && demo.report.loops.length, 'analyse de démo')
    check((await api.ask(0, 'Montre les 301', 'local')).count === 2, 'chat local')
    check(
      (await api.ask(0, 'Quels liens vers des 404 sont nouveaux ?', 'local')).focus.baseline === -1,
      'comparaison',
    )
    const scan = await api.scan('https://sillage.test/', 20, { javascript: false, resources: true })
    check(scan.data.pages.length === 3 && scan.report.duplicates.length === 1, 'analyse du crawl')
    check(scan.data.pages[0].technical?.titleCount === 1, 'mesures HTML natives')
    check(scan.data.pages[0].resources?.checked[0].status === 404, 'contrôle des fichiers')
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
    await measures()
    const served = await api.scan('http://localhost:3000', 20, { javascript: false })
    check(
      served.data.seed === 'https://sillage.test/' && served.data.server.declared,
      'adresse publique d’un serveur local',
    )
    const origins = (await api.list()).map((entry) => entry.server ?? 'en ligne')
    check(origins.join() === 'http://localhost:3000,en ligne,en ligne', 'serveur dans l’historique')
    check(
      (await api.ask(served.id, 'Quels liens vers des 404 sont nouveaux ?', 'local')).focus.baseline ===
        next.id,
      'site en ligne pris pour référence',
    )
    const rendered = await api.scan('https://rendu.test/', 2, { javascript: true })
    check(rendered.data.javascript, 'mode de rendu enregistré')
    const modes = await Promise.all(['https://rendu.test/', 'https://sillage.test/'].map(api.rendered))
    check(modes.join('|') === rendered.id + '|', 'mode de rendu relu')
    check(
      rendered.data.pages.every((page) => page.title === 'Titre du script'),
      'rendu JavaScript · ' + JSON.stringify(rendered.data.pages.map((page) => page.error)),
    )
    const denied = await api.scan('http://169.254.169.254/', 20, { javascript: false }).then(
      () => '',
      (err) => String(err),
    )
    check(denied.includes('ne peut pas être explorée'), 'filtrage d’adresse')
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
