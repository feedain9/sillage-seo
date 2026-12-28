import type {
  GoogleAudit,
  GoogleCommand,
  GoogleLab,
  GooglePeriod,
  GoogleReport,
  GoogleRequest,
  GoogleRow,
  GoogleSource,
} from './google-types.ts'

// Seuls les messages rédigés ici ou par le client API sortent du processus principal.
export class GoogleError extends Error {}

/** Un vrai serveur de développement porte souvent un nom en .test. Ses mesures seraient inventées. */
export function isDemo({ seed, server }: GoogleAudit) {
  return !server && new URL(seed).hostname.replace(/\.$/, '').endsWith('.test')
}

export function googlePeriod(today = Date.now()): GooglePeriod {
  const day = (offset: number) => new Date(today - offset * 86400000).toISOString().slice(0, 10)
  return { start: day(30), end: day(3) }
}

export function eligiblePage(page: GoogleAudit['pages'][number], seed: string) {
  const url = URL.parse(page.url)
  return Boolean(
    url &&
    url.origin === new URL(seed).origin &&
    /^https?:$/.test(url.protocol) &&
    url.href === page.url &&
    !url.username &&
    !url.password &&
    !/[?#]/.test(page.url) &&
    page.url.length <= 2048 &&
    page.status === 200 &&
    !page.error &&
    /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(page.contentType),
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
}

function validDay(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}

export function parseGoogleCommand(value: unknown): GoogleCommand {
  if (record(value)) {
    const { action, format, request } = value
    if (
      (action === 'status' ||
        action === 'auth' ||
        action === 'key' ||
        action === 'clear' ||
        action === 'cancel') &&
      exactKeys(value, ['action'])
    )
      return { action }
    if (
      action === 'export' &&
      (format === 'json' || format === 'csv') &&
      exactKeys(value, ['action', 'format'])
    )
      return { action, format }
    if (
      action === 'run' &&
      exactKeys(value, ['action', 'request']) &&
      record(request) &&
      exactKeys(request, ['start', 'end', 'gsc', 'ga4', 'pages', 'device'])
    ) {
      const { start, end, gsc, ga4, pages, device } = request
      if (
        !validDay(start) ||
        !validDay(end) ||
        start > end ||
        Date.parse(end) > Date.now() ||
        Date.parse(end) - Date.parse(start) >= 366 * 86400000
      )
        throw new GoogleError('Choisis une période passée ou en cours de 1 à 366 jours.')
      if (
        typeof gsc !== 'string' ||
        gsc.length > 512 ||
        /[\s\p{Cc}]/u.test(gsc) ||
        typeof ga4 !== 'string' ||
        (ga4 && !/^[1-9]\d{0,14}$/.test(ga4))
      )
        throw new GoogleError('Vérifie la propriété Search Console et le numéro de propriété GA4.')
      if (
        !Array.isArray(pages) ||
        pages.length > 5 ||
        new Set(pages).size !== pages.length ||
        ![...pages].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        (device !== 'mobile' && device !== 'desktop' && device !== 'both')
      )
        throw new GoogleError('Choisis au maximum cinq pages et un profil PageSpeed.')
      if (!gsc && !ga4 && !pages.length)
        throw new GoogleError('Choisis au moins une source de mesures.')
      return { action, request: { start, end, gsc, ga4, pages, device } }
    }
  }
  throw new GoogleError('Commande Google invalide.')
}

export function validateGoogleRequest(data: GoogleAudit, request: GoogleRequest) {
  const seed = new URL(data.seed)
  if (request.gsc) {
    const prefix = URL.parse(request.gsc)
    const domain = /^sc-domain:([a-z0-9][a-z0-9.-]*\.[a-z0-9-]+)$/.exec(request.gsc)?.[1]
    if (
      !(domain && (seed.hostname === domain || seed.hostname.endsWith('.' + domain))) &&
      !(
        prefix &&
        prefix.origin === seed.origin &&
        prefix.href === request.gsc &&
        !prefix.username &&
        !prefix.password &&
        !/[?#]/.test(request.gsc) &&
        data.pages.some((p) => p.url.startsWith(request.gsc))
      )
    )
      throw new GoogleError(
        'Utilise le préfixe exact de la propriété Search Console, avec le / final, ou sc-domain: suivi du domaine du site.',
      )
  }
  for (const n of request.pages) {
    const page = data.pages[n]
    if (!page || !eligiblePage(page, data.seed))
      throw new GoogleError('PageSpeed exige une page HTML en 200 de ce site, sans paramètres.')
  }
}

export function googlePreview(data: GoogleAudit, req: GoogleRequest, service: boolean, key: boolean) {
  const lines: string[] = []
  if (isDemo(data)) return 'Données fictives · Aucun envoi à Google.'
  if (req.gsc || req.ga4) {
    if (service)
      lines.push(
        'OAuth Google · Adresse du compte de service et assertion signée pour les sources sélectionnées, en lecture seule.',
      )
    lines.push('Période du ' + req.start + ' au ' + req.end + ' · Autorisation par jeton OAuth.')
    if (req.gsc)
      lines.push(
        'Search Console · ' + req.gsc + ' · Clics, impressions et position par page, recherche Web.',
      )
    if (req.ga4) lines.push('GA4 · Propriété ' + req.ga4 + ' · Sessions par URL complète.')
    lines.push(
      'Une requête par propriété. Rapprochement local, aucune liste du crawl transmise à ces deux services.',
    )
  }
  if (req.pages.length) {
    const mode =
      req.device === 'both' ? 'mobile et bureau' : req.device === 'mobile' ? 'mobile' : 'bureau'
    const count = req.pages.length * (req.device === 'both' ? 2 : 1)
    lines.push(
      'PageSpeed Insights · ' +
        mode +
        ' · ' +
        count +
        ' analyse(s) ' +
        (key ? 'avec clé API.' : 'sans clé API.') +
        ' Google visitera ces URL et pourra suivre leurs redirections.' +
        (data.server ? ` Il mesure la version en ligne, pas ${data.server.origin}.` : ''),
    )
    for (const n of req.pages) lines.push(data.pages[n].url)
  }
  return lines.join('\n')
}

export function emptyGoogleReport(data: GoogleAudit): GoogleReport {
  return {
    demo: isDemo(data),
    rows: data.pages.map(({ url, status }, page) => ({ page, url, status })),
    errors: [],
  }
}

export function demoGoogleReport(data: GoogleAudit, period = googlePeriod()): GoogleReport {
  if (!isDemo(data)) throw new GoogleError('Exemple disponible uniquement pour les domaines .test.')
  const report = emptyGoogleReport(data)
  let matched = 0
  const days = 1 + (Date.parse(period.end) - Date.parse(period.start)) / 86400000
  for (const row of report.rows) {
    if (!eligiblePage(data.pages[row.page], data.seed)) continue
    const n = row.page + 1
    row.clicks = Math.round(((2 + ((n * 43) % 137)) * days) / 7)
    row.impressions = row.clicks * (8 + ((n * 7) % 29))
    row.position = 1 + ((n * 19) % 120) / 10
    row.sessions = row.clicks + Math.round(days * (2 + (n % 6)))
    const lab = (offset: number): GoogleLab => ({
      score: Math.min(100, 47 + ((n * 19) % 45) + offset),
      lcpMs: Math.max(850, 3950 - ((n * 253) % 2400) - offset * 53),
      tbtMs: Math.max(20, 390 - ((n * 17) % 260) - offset * 6),
      cls: ((n * 23) % 18) / 100,
      at: period.end + 'T12:00:00.000Z',
      redirected: false,
    })
    row.mobile = lab(0)
    row.desktop = lab(15)
    matched++
  }
  const source = { start: period.start, end: period.end, received: matched, matched, limited: false }
  report.gsc = { ...source, property: new URL(data.seed).origin + '/' }
  report.ga4 = { ...source, property: 'Exemple' }
  return report
}

export function googleMetrics(report: GoogleReport) {
  const clicks = report.rows.filter((row) => row.clicks !== undefined)
  const sessions = report.rows.filter((row) => row.sessions !== undefined)
  const psi = report.rows.filter((row) => row.mobile || row.desktop)
  const max = (rows: GoogleRow[], field: 'clicks' | 'sessions') =>
    rows.reduce<GoogleRow | undefined>(
      (best, row) => (!best || row[field]! > best[field]! ? row : best),
      undefined,
    )
  const worst = (device: 'mobile' | 'desktop') =>
    psi.reduce<GoogleRow | undefined>(
      (prev, row) => (row[device] && (!prev || row[device].score < prev[device]!.score) ? row : prev),
      undefined,
    )
  return {
    clicks: clicks.length ? clicks.reduce((s, r) => s + r.clicks!, 0) : undefined,
    impressions: clicks.length ? clicks.reduce((s, r) => s + r.impressions!, 0) : undefined,
    searchPages: clicks.length,
    gaPages: sessions.length,
    labPages: psi.length,
    bestSearch: max(clicks, 'clicks'),
    bestSessions: max(sessions, 'sessions'),
    slowMobile: worst('mobile'),
    slowDesktop: worst('desktop'),
  }
}

export function describeGoogle(report: GoogleReport) {
  const m = googleMetrics(report)
  const messages = [report.demo ? 'Données fictives.' : 'Mesures Google de cet audit.']
  const range = (s: GoogleSource) => 'du ' + s.start + ' au ' + s.end
  if (report.gsc)
    messages.push(
      'Search Console ' +
        range(report.gsc) +
        ' · ' +
        m.searchPages +
        ' URL rapprochées' +
        (m.clicks !== undefined
          ? ' · ' + m.clicks + ' clics et ' + m.impressions + ' impressions.'
          : '.'),
    )
  if (report.ga4)
    messages.push(
      'GA4 ' +
        range(report.ga4) +
        ' · ' +
        m.gaPages +
        ' URL rapprochées' +
        (m.bestSessions
          ? ' · maximum de ' + m.bestSessions.sessions + ' sessions sur une même page.'
          : '.'),
    )
  if (m.labPages)
    messages.push(
      'PageSpeed · ' +
        m.labPages +
        ' URL mesurées.' +
        (m.slowMobile ? ' Minimum mobile ' + m.slowMobile.mobile!.score + '/100.' : '') +
        (m.slowDesktop ? ' Minimum bureau ' + m.slowDesktop.desktop!.score + '/100.' : ''),
    )
  if (report.errors.length || report.gsc?.limited || report.ga4?.limited)
    messages.push('Résultats partiels.')
  return messages.join(' ')
}

export function exportGoogle(report: GoogleReport, format: 'json' | 'csv') {
  const source = (s?: GoogleSource) =>
    s && { start: s.start, end: s.end, matched: s.matched, received: s.received, limited: s.limited }
  const rows = report.rows.map((row) => ({ ...row, url: row.url.split(/[?#]/, 1)[0] }))
  if (format === 'json')
    return (
      JSON.stringify(
        {
          demo: report.demo,
          redacted: true,
          gsc: source(report.gsc),
          ga4: source(report.ga4),
          errors: report.errors,
          rows,
        },
        null,
        2,
      ) + '\n'
    )
  const cell = (value: unknown) => {
    const text = String(value ?? '')
    return (
      '"' +
      (/^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋＠－]/u.test(text) ? "'" : '') +
      text.replaceAll('"', '""') +
      '"'
    )
  }
  const stats = (lab?: GoogleLab) => [
    lab?.score,
    lab?.lcpMs,
    lab?.cls,
    lab?.tbtMs,
    lab?.at,
    lab?.redirected,
  ]
  const fields = (prefix: string) =>
    ['score', 'lcpMs', 'cls', 'tbtMs', 'at', 'redirected'].map((name) => prefix + '_' + name)
  const header = [
    'demo',
    'page',
    'url',
    'status',
    'gscStart',
    'gscEnd',
    'clicks',
    'impressions',
    'position',
    'ga4Start',
    'ga4End',
    'sessions',
    ...fields('mobile'),
    ...fields('desktop'),
    'partial',
  ]
  return (
    [
      header,
      ...rows.map((r) => [
        report.demo,
        r.page,
        r.url,
        r.status,
        report.gsc?.start,
        report.gsc?.end,
        r.clicks,
        r.impressions,
        r.position,
        report.ga4?.start,
        report.ga4?.end,
        r.sessions,
        ...stats(r.mobile),
        ...stats(r.desktop),
        Boolean(report.errors.length || report.ga4?.limited || report.gsc?.limited),
      ]),
    ]
      .map((line) => line.map(cell).join(','))
      .join('\r\n') + '\r\n'
  )
}

export function googleLocalAnswer(report: GoogleReport | undefined, question: string) {
  const q = question.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const opportunity = /opportunit/.test(q)
  const traffic = /fort trafic|trafic eleve|plus de trafic|plus visite/.test(q)
  const speed = /page\s?speed|lighthouse|score mobile|score bureau|score desktop|\bpsi\b/.test(q)
  const ga = /\bga4\b|analytics|sessions/.test(q) || (traffic && !!report?.ga4?.matched)
  const search =
    traffic ||
    /search console|\bgsc\b|impressions?|position moyenne/.test(q) ||
    (/\bclics?\b/.test(q) && !/profondeur|\d+ clics?/.test(q))
  if (!opportunity && !speed && !ga && !search) return undefined
  const label = opportunity
    ? 'Opportunités SEO'
    : speed
      ? 'PageSpeed Insights'
      : ga
        ? 'Sessions GA4'
        : 'Search Console'
  const textPrefix = report?.demo ? 'Données fictives. ' : ''
  const empty = (hint: string) => ({ text: textPrefix + hint, urls: [] as string[], label })
  if (!report) return empty('Ouvre les mesures Google de cet audit pour consulter ces résultats.')
  const device = /bureau|desktop/.test(q) ? 'desktop' : 'mobile'
  const field = ga
    ? 'sessions'
    : q.includes('impression')
      ? 'impressions'
      : q.includes('position')
        ? 'position'
        : 'clicks'
  const value = (row: GoogleRow) =>
    opportunity ? row.impressions : speed ? row[device]?.score : row[field]
  const rows = report.rows.filter((row) => value(row) !== undefined)
  if (!rows.length)
    return empty('Aucune mesure correspondante. Vérifie la source et la période dans Google.')
  if (opportunity) {
    const candidates = rows
      .filter(
        (row) =>
          row.impressions! > 0 && row.position !== undefined && row.position >= 4 && row.position <= 15,
      )
      .sort((a, b) => b.impressions! - a.impressions!)
      .slice(0, 10)
    if (!candidates.length)
      return empty(
        'Aucune page avec impressions et position moyenne entre 4 et 15 dans les données disponibles.',
      )
    const first = candidates[0]
    return {
      text:
        textPrefix +
        'Pages en position moyenne de 4 à 15, classées par impressions décroissantes. La première totalise ' +
        first.impressions +
        ' impressions et ' +
        first.clicks +
        ' clics. Vérifie les requêtes et le titre avant de modifier la page.' +
        (report.gsc ? ' Période du ' + report.gsc.start + ' au ' + report.gsc.end + '.' : ''),
      urls: candidates.map((row) => row.url),
      label,
    }
  }
  const low =
    (speed && !/meilleur|plus rapide|plus haut|plus eleve/.test(q)) ||
    field === 'position' ||
    /moins|faible/.test(q)
  const top = rows.sort((a, b) => (low ? 1 : -1) * (value(a)! - value(b)!)).slice(0, 10)
  const unit = speed
    ? '/100 ' + (device === 'mobile' ? 'sur mobile' : 'sur ordinateur')
    : ga
      ? ' sessions'
      : field === 'impressions'
        ? ' impressions'
        : field === 'position'
          ? ' de position moyenne'
          : ' clics'
  const period = speed ? undefined : ga ? report.ga4 : report.gsc
  return {
    text:
      textPrefix +
      (period ? 'Du ' + period.start + ' au ' + period.end + ' · ' : '') +
      'Les ' +
      top.length +
      ' premiers résultats par ordre ' +
      (low ? 'croissant' : 'décroissant') +
      '. Première page · ' +
      new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(value(top[0])!) +
      unit +
      '.',
    urls: top.map((row) => row.url),
    label,
  }
}
