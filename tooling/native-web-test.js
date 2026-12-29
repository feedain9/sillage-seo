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
  // Les boîtes de dialogue, les notifications et Google sont simulés. Voir fixture.rs et google-fake.cjs.
  const dialogs = (...args) => window.__TAURI__.core.invoke('sillage', { op: 'pilot', args })
  async function measures() {
    const failure = (promise) => promise.then(() => '', String)
    const site = 'https://www.atelier.example/'
    const { id } = await api.scan(site, 20, { javascript: false })
    const google = (action, more) => api.google(id, { action, ...more })
    const period = { start: '2026-11-01', end: '2026-11-28' }
    const search = { gsc: site, stats: true, inspect: [0] }
    const request = { ...period, ...search, ga4: '123456789', speed: [0], device: 'both' }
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
    const { clicks, sessions, index, mobile, desktop } = report.rows[0]
    check(message === 'Mesures reçues.', 'Google · ' + message + report.errors)
    check(
      [clicks, sessions, index.verdict, mobile.score, desktop.score].join() === '40,75,PASS,62,91',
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
    // La personne quitte le panneau juste après son clic. La question n’a plus à s’ouvrir. Sur un Mac
    // chargé, elle s’ouvre parfois avant l’arrêt. Il faut alors recommencer.
    for (let turn = 1, stopped; !stopped; turn++) {
      let over = false
      const left = send().finally(() => (over = true))
      while (!over) await google('cancel')
      stopped = (await left).message.startsWith('Analyse interrompue.')
      const asked = (await dialogs('events')).length
      check(stopped ? !asked : asked, 'Google · question posée après un arrêt')
      check(stopped || turn < 20, 'Google · panneau quitté')
    }
    // Les liens à ajouter lisent les mesures d’un audit sans oublier celles d’un autre.
    check((await api.googleReport(0)) === null, 'Google · mesures d’un autre audit')
    check((await api.googleReport(id)).rows[0].clicks === 40, 'Google · mesures relues')
    check((await google('status')).credential === 'token', 'Google · accès gardé après lecture')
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
  const banner = () => document.querySelector('.notice.warn')
  // Une page tombe en 404 entre deux visites. L’alerte ouvre ces deux audits dans Suivi. Le lien vers
  // elle, ignoré entre-temps, ne compte nulle part.
  async function alert({ add, act, ended }) {
    const id = await add('https://casse.test/', Date.now() + 86400000)
    await act('run', id)
    const first = await ended(id)
    check(first.message === '3 URL · Première mesure avec ces réglages', 'avant · ' + first.message)
    const sorted = { ignored: [{ code: 'broken_link' }], done: [], rules: [] }
    const kept = () => api.triage('https://casse.test/second').then(JSON.stringify)
    check((await kept()) === 'null', 'tri d’un site jamais trié')
    await api.triage('https://casse.test/', sorted)
    const wrong = await api.triage('https://casse.test/', { ignored: 1 }).then(() => '', String)
    check(wrong.includes('illisible'), 'tri invalide refusé')
    check((await kept()) === JSON.stringify(sorted), 'tri relu · ' + (await kept()))
    await dialogs('events')
    await act('run', id)
    const { message, alert } = await ended(id)
    const news = 'Erreur HTTP 4xx (1 page)'
    check(
      message === '3 URL · Nouveau · ' + news && alert.pair.a === first.auditId,
      'alerte · ' + message,
    )
    let told = []
    while (!told.length) told = await dialogs('events')
    check(told[0].notified === 'Nouveau sur casse.test' && told[0].text === news, 'notification')
    await wait(() => banner()?.textContent.includes('Nouveau sur casse.test'), 'bandeau de l’alerte')
    banner().querySelector('.reply').click()
    const part = () => document.querySelector('.trackTiles [aria-pressed=true]')?.textContent
    await wait(part, 'suivi de l’alerte')
    check(/^Problèmes apparus1\s+sur 1\s+page$/.test(part()), 'suivi de l’alerte · ' + part())
    await click('Retour au crawl')
    await wait(() => address() && !banner(), 'alerte vue')
    await act('remove', id)
  }
  // Un site qui ne répond plus s’annonce aussi. Sans audit à montrer, l’alerte ouvre la planification.
  async function failing({ add, act, ended }) {
    const id = await add('https://muet.test/', Date.now() + 86400000)
    await act('run', id)
    const { state, message, alert } = await ended(id)
    check(state === 'failed' && alert.text === message && !alert.pair, 'échec · ' + message)
    await wait(() => banner()?.textContent.includes('Visite en échec sur muet.test'), 'bandeau d’échec')
    banner().querySelector('.reply').click()
    const visits = () => document.querySelector('.job')?.parentElement.textContent
    await wait(() => visits()?.includes(message), 'échec expliqué')
    await click('Retour au crawl')
    await wait(() => address() && !banner(), 'échec oublié')
    await act('remove', id)
  }
  // Une visite planifiée porte sur un site en ligne. Ici, elle passe toujours par le site simulé.
  async function planning() {
    const act = (action, id) => api.schedule({ action, id })
    const add = async (seed, start, more) => {
      const plan = { seed, start, limit: 20, javascript: false, cadence: 'daily', ...more }
      return (await api.schedule({ action: 'add', plan })).find((visit) => visit.seed === seed).id
    }
    const read = async (id) => (await api.schedule()).find((visit) => visit.id === id)
    async function ended(id) {
      const end = Date.now() + 15000
      for (;;) {
        const visit = await read(id)
        if (['done', 'failed'].includes(visit.state)) return visit
        check(Date.now() < end, 'visite planifiée sans fin · ' + JSON.stringify(visit))
      }
    }
    // À la sortie de veille, le nom de ce site ne répond pas tout de suite. L’échéance attend.
    const settings = { mobile: true, scope: { list: ['/second'] } }
    const morning = await ended(await add('https://reveil.test/', Date.now() + 200, settings))
    check(
      morning.message === '2 URL · Première mesure avec ces réglages',
      'visite à l’heure dite · ' + morning.message,
    )
    check(morning.scope.list === 1 && morning.next > Date.now(), 'échéance suivante')
    const { data } = await api.open(morning.auditId)
    check(data.mobile && data.scope.list === 1 && data.pages.length === 2, 'réglages planifiés')
    await act('run', morning.id)
    check(
      (await ended(morning.id)).message === '2 URL · Aucune nouvelle erreur',
      'comparaison de la visite planifiée',
    )
    // Une erreur du programme n’arrête que sa visite. La suivante a lieu.
    const crashed = await add('https://erreur.test/', Date.now() + 200)
    const after = await add('https://sillage.test/', Date.now() + 300)
    check(
      (await ended(crashed)).message === 'Une erreur de Sillage a interrompu la visite.',
      'visite interrompue par une erreur',
    )
    check((await ended(after)).state === 'done', 'visite après une erreur')
    for (const id of [crashed, after]) await act('remove', id)
    await alert({ add, act, ended })
    await failing({ add, act, ended })
    // Une visite qui dure laisse poser une question, pas lancer un second crawl.
    const slow = await add('https://pause.test/', Date.now() + 86400000)
    await act('run', slow)
    check((await read(slow)).state === 'running', 'visite prise en charge')
    check((await api.ask(0, 'Montre les 301', 'local')).count === 2, 'chat pendant une visite')
    const refused = await api.scan('https://sillage.test/', 20, { javascript: false }).catch(String)
    check(String(refused).includes('Une visite planifiée est en cours.'), 'deux crawls à la fois')
    await api.stop()
    await act('stop', morning.id)
    check((await read(slow)).state === 'running', 'visite arrêtée par un autre bouton')
    await act('stop', slow)
    check((await ended(slow)).message === 'Visite arrêtée.', 'arrêt de la visite')
    // build-native.mjs a préparé l’historique, la planification et le tri d’une version classique.
    const copy = async () => {
      await dialogs('answer', 'Importer')
      return JSON.stringify(await api.importHistory())
    }
    const copied = [await copy(), await copy()].join()
    const [all, none] = [1, 0].map((n) => JSON.stringify({ audits: n, plans: n, sites: n }))
    check(copied === all + ',' + none, 'import · ' + copied)
    const [{ code }] = (await api.triage('https://classique.test/')).ignored
    check(code === 'noindex', 'tri importé')
    const imported = (await api.schedule()).filter((visit) => !visit.enabled)
    check(imported.map((visit) => visit.seed).join() === 'https://classique.test/', 'import en pause')
    // L’écran affiche ces trois visites, puis ouvre l’audit de la première.
    await click('Outils')
    await click('Planification')
    await wait(() => document.querySelectorAll('.job').length === 3, 'visites affichées')
    const shown = [...document.querySelectorAll('.job')].map((job) => job.textContent)
    check(
      shown.some((text) => /reveil\.test.*20 URL · Liste, Mobile.*Liste de 1 adresse/.test(text)),
      'réglages affichés · ' + shown.join(' | '),
    )
    await click('Ouvrir l’audit')
    await wait(() => address()?.value === 'https://reveil.test/', 'audit de la visite planifiée')
  }
  async function click(label) {
    const match = () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
    await wait(match, label)
    match().click()
  }
  try {
    await wait(
      () => document.querySelectorAll('button.row').length === 24,
      '24 lignes absentes ' + document.querySelector('.notice')?.innerText,
    )
    check(document.querySelector('.modelTrigger')?.textContent.includes('Analyse locale'), 'mode local')
    check(address().value === 'exemple.test', 'adresse saisie perdue')
    // Seule une page de confiance peut copier. Ne rien écrire dans le presse-papiers de ce Mac.
    check(isSecureContext && navigator.clipboard.writeText, 'boutons de copie')
    await click('Outils')
    await click('Audit technique')
    await wait(() => document.querySelectorAll('.auditControl').length === 126, 'catalogue technique')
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
    // build-native.mjs relit ce PDF.
    await click('Exporter PDF')
    const status = () => document.querySelector('.reportPanel [role="status"]').textContent
    await wait(() => !['', 'Création du rapport…'].includes(status()), 'rapport PDF')
    check(status() === 'Rapport PDF exporté.', 'rapport PDF · ' + status())
    await click('Retour au crawl')
    // La case du rendu se retrouve dans la barre d’adresse.
    document.querySelector('[title^="Options du crawl"]').click()
    const rendering = () => document.querySelector('dialog #javascript')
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
    const controls = { javascript: false, resources: true, external: true }
    const scan = await api.scan('https://sillage.test/', 20, controls)
    check(scan.data.pages.length === 3 && scan.report.duplicates.length === 1, 'analyse du crawl')
    check(scan.data.pages[0].technical?.titleCount === 1, 'mesures HTML natives')
    check(scan.data.pages[0].resources?.checked[0].status === 404, 'contrôle des fichiers')
    const [{ outbound }] = scan.data.pages
    check(outbound?.checked[0].url === 'https://ailleurs.example/missing', 'liens externes contrôlés')
    check(outbound.checked[0].status === 404, 'lien externe cassé')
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
    const phone = await api.scan('https://sillage.test/', 20, {
      javascript: false,
      mobile: true,
      scope: { list: ['/second'], ignore: ['utm_*'] },
    })
    const read = phone.data.pages.map((page) => new URL(page.url).pathname)
    check(read.join() === '/,/second' && phone.data.scope.list === 1, 'liste d’adresses')
    const modes = await Promise.all(['https://rendu.test/', 'https://sillage.test/'].map(api.modes))
    const expected = [[{ id: rendered.id, javascript: true }], [{ id: phone.id, mobile: true }]]
    check(JSON.stringify(modes) === JSON.stringify(expected), 'modes de lecture relus')
    const lists = (await api.list()).filter((entry) => entry.list).map((entry) => entry.id)
    check(lists.join() === String(phone.id), 'liste reconnue dans l’historique')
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
    await planning()
    document.title = 'SILLAGE_TEST_OK'
  } catch (e) {
    document.title = 'SILLAGE_TEST_ERROR ' + String(e).slice(0, 200)
  }
})
