import { audit, type Filter } from './audit.ts'
import { partialReasons } from './coverage.ts'
import { blockedForSearch, geoAudit, geoBots, indexLabels, type GeoRow } from './geo.ts'
import { scopeNotes } from './scope.ts'
import { technicalAudit } from './technical-audit.ts'
import type { AuditCode } from './technical-rules.ts'
import { sealed, serverNotes } from './technical-server.ts'
import { designates, untouched, type Triage } from './triage.ts'
import type { Crawl } from './types.ts'

export const reportSections = {
  summary: 'Synthèse',
  seo: 'Contrôles SEO',
  geo: 'Audit GEO',
  actions: 'Plan d’action',
}
export const reportPriorities = {
  all: 'Toutes les priorités',
  high: 'Haute',
  medium: 'Moyenne',
  low: 'Basse',
}
type Section = keyof typeof reportSections
type Priority = Exclude<keyof typeof reportPriorities, 'all'>
export type ReportOptions = {
  agency: string
  client: string
  sections: Section[]
  priority: keyof typeof reportPriorities
  filter: string
  redact: boolean
  limit: number
}
export const defaultReportOptions: ReportOptions = {
  agency: '',
  client: '',
  sections: ['summary', 'seo', 'geo', 'actions'],
  priority: 'all',
  filter: '',
  redact: true,
  limit: 50,
}

function plainText(value: unknown, max: number) {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
}

export function validateReportOptions(options: unknown): asserts options is ReportOptions {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.getPrototypeOf(options) !== Object.prototype ||
    Reflect.ownKeys(options).length !== Object.keys(defaultReportOptions).length ||
    !Object.keys(defaultReportOptions).every((k) => Object.hasOwn(options, k))
  )
    throw new Error('Options de rapport invalides.')
  const obj = options as Record<string, unknown>
  if (!plainText(obj.agency, 100) || !plainText(obj.client, 100) || !plainText(obj.filter, 256))
    throw new Error(
      'Agence et client acceptent 100 caractères chacun, le filtre en accepte 256. Texte simple uniquement.',
    )
  if (
    !Array.isArray(obj.sections) ||
    obj.sections.length < 1 ||
    obj.sections.length > 4 ||
    new Set(obj.sections).size !== obj.sections.length ||
    !Array.from(obj.sections).every((s) => typeof s === 'string' && Object.hasOwn(reportSections, s))
  )
    throw new Error('Sélectionne au moins une section valide, sans doublon.')
  if (typeof obj.priority !== 'string' || !Object.hasOwn(reportPriorities, obj.priority))
    throw new Error('Priorité de rapport invalide.')
  if (typeof obj.redact !== 'boolean')
    throw new Error('Le masquage des paramètres doit être activé ou désactivé.')
  if (typeof obj.limit !== 'number' || !Number.isInteger(obj.limit) || obj.limit < 1 || obj.limit > 500)
    throw new Error('Le nombre de lignes doit être compris entre 1 et 500.')
}

function displayUrl(value: string, redact: boolean) {
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol)) return 'URL invalide'
  url.username = ''
  url.password = ''
  url.hash = ''
  if (redact) url.search = ''
  return url.href
}

type Finding = { priority: Priority; label: string; action: string }
/** Le dernier nom est le contrôle de l’audit technique qui dit la même chose. */
const checks: [Filter, Priority, string, string, AuditCode?][] = [
  [
    'broken',
    'high',
    'Erreur HTTP',
    'Corriger la réponse HTTP ou mettre à jour les liens vers cette URL.',
    'http_4xx',
  ],
  [
    'incoming',
    'high',
    'Lien vers une erreur HTTP',
    'Remplacer chaque lien cassé par sa destination finale.',
    'broken_link',
  ],
  [
    'failed',
    'high',
    'Lecture incomplète',
    'Contrôler la disponibilité du site, le certificat et les conditions du crawl.',
    'crawl_failed',
  ],
  ['title', 'medium', 'Titre absent', 'Rédiger un titre distinct qui résume la page.', 'title_missing'],
  [
    'duplicate',
    'medium',
    'Titre dupliqué',
    'Différencier les titres des pages aux intentions distinctes.',
    'duplicate_title',
  ],
  [
    'h1',
    'medium',
    'H1 absent',
    'Vérifier la présence d’un titre principal dans la version publiée.',
    'h1_missing',
  ],
  [
    'description',
    'low',
    'Description absente',
    'Rédiger un résumé pour les pages importantes.',
    'description_missing',
  ],
  [
    'canonical',
    'low',
    'Canonique absente',
    'Vérifier si d’autres adresses donnent accès à ce contenu.',
    'canonical_missing',
  ],
  ['noindex', 'low', 'Noindex', 'Confirmer que la directive noindex est intentionnelle.', 'noindex'],
  [
    'robots',
    'low',
    'Refus à SillageBot',
    'Vérifier le périmètre autorisé dans robots.txt.',
    'robots_blocked',
  ],
  ['redirects', 'low', 'Redirection', 'Contrôler la destination finale de la redirection.'],
]
const levels = { error: 'high', warning: 'medium', notice: 'low' } as const
const rank = { high: 0, medium: 1, low: 2, info: 3 }
type Row = {
  position: number
  url: string
  status: number | null
  priority: Priority | 'info'
  labels: string[]
  detail: string
  actions: string[]
}

function geoDetail(row: GeoRow) {
  if (!row.bots) return 'Signaux GEO inconnus'
  const blocked = geoBots.filter((agent) => row.bots?.[agent]?.allowed === false)
  const unknown = geoBots.filter((agent) => !row.bots?.[agent])
  const text = [indexLabels[row.index]]
  if (blocked.length) text.push('Refus pour ' + blocked.join(', '))
  if (unknown.length) text.push('Règles inconnues pour ' + unknown.join(', '))
  if (!blocked.length && !unknown.length) text.push('Aucun refus dans robots.txt')
  const doc = row.document
  if (doc) {
    text.push(
      `JSON-LD ${doc.jsonLd} (${doc.invalidJson} en erreur)`,
      `H2 ${doc.h2}`,
      `Passages ${doc.passages}/${doc.paragraphs}`,
      `Références ${doc.sources === 256 ? '≥' : ''}${doc.sources}`,
    )
    if (doc.limited) text.push('Lecture partielle du JSON-LD')
  } else text.push('Contenu non évalué')
  return text.join(' · ')
}

/**
 * The preview and both exports share the same scopes, priority ordering and row cap. Ce que la personne
 * ignore n’y figure pas, et ses propres contrôles s’y ajoutent.
 */
export function reportModel(
  data: Crawl,
  options: ReportOptions,
  triage: Triage = untouched,
  audited = () => technicalAudit(data, triage),
) {
  validateReportOptions(options)
  const show = (s: Section) => options.sections.includes(s)
  const query = options.filter.trim().toLowerCase()
  const positions: number[] = []
  const scope = {
    ...data,
    pages: data.pages.filter((p, i) => {
      if (!p.url.toLowerCase().includes(query)) return false
      positions.push(i)
      return true
    }),
  }
  // Keep the entire graph and title index so filtering never hides a broken target or duplicate.
  const actionsOnly = show('actions') && !show('seo') && !show('geo')
  const geo = show('geo') || actionsOnly ? geoAudit(scope) : null
  const findings = new Map<string, Finding[]>()
  const report = triage.ignored.length || triage.rules.length ? audited() : undefined
  const skips = designates(triage.ignored, new URL(data.seed).origin)
  const pairs = (rows: { code: string; url: string }[] = []) =>
    new Set(rows.map(({ code, url }) => code + ' ' + url))
  const [found, dropped] = [pairs(report?.findings), pairs(report?.ignored)]
  const kept = new Set(scope.pages.map((page) => page.url))
  let ignored = 0
  /** Écarté avec son contrôle, sa page ou son dossier, ou preuve par preuve jusqu’à la dernière. */
  function skipped(url: string, code: AuditCode | '') {
    const pair = code + ' ' + url
    return !!skips?.({ code, url }) || (dropped.has(pair) && !found.has(pair))
  }
  const wanted = (priority: Priority) => options.priority === 'all' || priority === options.priority
  function aside(url: string, priority: Priority) {
    if (wanted(priority) && kept.has(url)) ignored++
  }
  function add(
    url: string,
    priority: Priority,
    label: string,
    action: string,
    code: AuditCode | '' = '',
  ) {
    if (skipped(url, code)) return aside(url, priority)
    if (!wanted(priority)) return
    const list = findings.get(url) ?? []
    list.push({ priority, label, action })
    findings.set(url, list)
  }
  if (show('seo') || actionsOnly) {
    const groups = audit(data).groups
    // Une directive posée sur tout un serveur ne concerne aucune page en particulier.
    const excluded = sealed(data)
    for (const [key, priority, label, action, code] of checks) {
      if (key === 'noindex' && excluded) continue
      for (const { url, status } of groups[key]) {
        const failed = key === 'broken' && (status ?? 0) >= 500
        add(url, priority, label, action, failed ? 'http_5xx' : code)
      }
    }
    for (const { code } of triage.rules) {
      const { severity, title, fix } = report!.rules[code]
      const priority = levels[severity]
      for (const row of report!.findings) if (row.code === code) add(row.url, priority, title, fix)
      for (const row of report!.ignored) if (row.code === code) aside(row.url, priority)
    }
  }
  for (const row of geo?.rows ?? []) {
    if (row.document?.invalidJson)
      add(
        row.url,
        'medium',
        'Syntaxe JSON-LD incorrecte',
        'Corriger les erreurs JSON puis vérifier le balisage avec le contenu visible.',
        'jsonld_invalid',
      )
    if (row.document?.limited)
      add(
        row.url,
        'low',
        'Analyse JSON-LD partielle',
        'Contrôler les blocs JSON-LD au-delà des limites de collecte.',
      )
    if (blockedForSearch(row))
      add(
        row.url,
        'low',
        'Accès de recherche IA restreint',
        'Confirmer les refus de recherche IA avant de modifier robots.txt.',
        'search_bot_blocked',
      )
    if (row.index === 'canonical')
      add(
        row.url,
        'low',
        'Canonique différente',
        'Vérifier que la canonique pointe vers la bonne version.',
      )
  }
  const rows: Row[] = []
  if (show('seo') || show('geo') || show('actions')) {
    scope.pages.forEach((page, i) => {
      const list = (findings.get(page.url) ?? []).sort((a, b) => rank[a.priority] - rank[b.priority])
      if (!list.length && (options.priority !== 'all' || actionsOnly)) return
      rows.push({
        position: positions[i],
        url: displayUrl(page.url, options.redact),
        status: page.status,
        priority: list[0]?.priority ?? 'info',
        labels: list.map((f) => f.label),
        actions: show('actions') ? list.map((f) => f.action) : [],
        detail: show('geo') && geo ? geoDetail(geo.rows[i]) : '',
      })
    })
  }
  rows.sort((a, b) => rank[a.priority] - rank[b.priority])
  const selected = rows.slice(0, options.limit)
  const actions = new Map<string, number>()
  for (const row of selected)
    for (const action of row.actions) actions.set(action, (actions.get(action) ?? 0) + 1)
  const coverage = data.truncated
    ? 'Crawl partiel' + (partialReasons(data) ? ' · ' + partialReasons(data) : '')
    : 'Fin du parcours configuré'
  const filters = [
    query ? 'Filtre URL actif' : 'Toutes les URL',
    (!show('seo') && !show('geo') && !show('actions')) || options.priority === 'all'
      ? reportPriorities.all
      : 'Priorité ' + reportPriorities[options.priority].toLowerCase(),
    options.redact ? 'Paramètres masqués' : 'Paramètres conservés',
    ...(ignored ? ['Constats ignorés · ' + ignored] : []),
  ]
  return {
    agency: options.agency.trim() || 'Sillage',
    client: options.client.trim(),
    site: displayUrl(data.seed, options.redact),
    created: data.created
      ? new Date(data.created).toLocaleString('fr-FR', {
          timeZone: 'UTC',
          dateStyle: 'long',
          timeStyle: 'short',
        }) + ' UTC'
      : 'Date inconnue',
    rules: data.rulesVersion ?? 'inconnues',
    mode:
      (data.javascript === undefined
        ? 'Rendu inconnu'
        : data.javascript
          ? 'Rendu JavaScript demandé'
          : 'HTML initial') + (data.mobile ? ' · Version mobile' : ''),
    scope: scope.pages.length + ' URL sur ' + data.pages.length + ' · ' + filters.join(' · '),
    coverage,
    notes: [...scopeNotes({ scope: data.scope }, options.redact), ...serverNotes(data)].join(' '),
    summary: show('summary')
      ? ([
          ['URL retenues', scope.pages.length],
          [
            'Réponses 2xx',
            scope.pages.filter((p) => p.status && p.status >= 200 && p.status < 300).length,
          ],
          ['Erreurs HTTP', scope.pages.filter((p) => (p.status ?? 0) >= 400).length],
          ['Sans statut HTTP', scope.pages.filter((p) => p.status === null).length],
        ] as const)
      : null,
    geo: show('geo') && geo ? { summary: geo.summary, robots: geo.robots } : null,
    actions: [...actions],
    total: rows.length,
    rows: selected,
    showRows: show('seo') || show('geo') || show('actions'),
    showSeo: show('seo'),
    showActions: show('actions'),
  }
}

function escape(value: string | number) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// À l’impression, les lignes d’un tableau sont des blocs. WebKit couperait sinon une ligne entre deux pages.
const sheet = `
@page{size:A4;margin:16mm}
*{box-sizing:border-box}
body{margin:auto;max-width:980px;color:#26251e;background:#fff;padding:6%;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
header{padding-bottom:18px}
h1,h2,p{margin:0 0 8px}h1{font-size:2em;font-weight:550;line-height:1.15;letter-spacing:-.02em}h2{font-size:1.25em;margin-top:24px;break-after:avoid}
small,.muted{color:#605d57;font-size:.9em}
.kicker{font-weight:550;color:#a93600;font-size:1.1em}
.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}
.metrics p{padding:10px 12px;border:1px solid #d6d5cf;border-radius:8px;font-size:.9em}
.metrics strong{display:block;color:#26251e;font-size:1.7em;font-weight:550}
table{width:100%;margin-bottom:10px;border-collapse:collapse;table-layout:fixed;font-size:.94em}
th,td{text-align:left;padding:9px 5px;border-bottom:1px solid #e6e5e0;vertical-align:top}
th{font-size:.9em;background:#ebeae5}tr,li,.metrics{break-inside:avoid}
td p:last-child{margin:0}ul{padding-left:18px;margin:6px 0}
.high{color:#ac1c40}.medium{color:#824d04}.low{color:#096348}.info{color:#605d57}
footer{margin-top:24px;padding-top:12px;border-top:1px solid #d6d5cf;font-size:.86em;color:#605d57}
@media(max-width:600px){body{font-size:13px}.metrics{grid-template-columns:1fr 1fr}}
@media print{body{padding:0;font-size:10pt}table,thead,tbody{display:block}tr{display:flex}th,td{flex:1 1 0;min-width:0}}
`

export function reportHtml(data: Crawl, options: ReportOptions, triage?: Triage): string {
  const model = reportModel(data, options, triage)
  const { geo } = model
  const stat = geo?.summary
  const client = model.client ? ' · ' + escape(model.client) : ''
  const geoSummary =
    geo && stat
      ? `<h2>Audit GEO</h2>
  ${
    stat.observed
      ? `<p>Refus à au moins un robot de recherche IA selon robots.txt · ${stat.searchBlocked} URL sur ${stat.observed}.</p>
  <table><thead><tr><th>Robot</th><th>Usage</th><th>Accord</th><th>Refus</th><th>Inconnu</th></tr></thead><tbody>${geo.robots.map((bot) => `<tr><td>${bot.agent}</td><td>${bot.purpose}</td><td>${bot.allowed}</td><td>${bot.blocked}</td><td>${bot.unknown}</td></tr>`).join('')}</tbody></table>
  <p>Documents HTML analysés · ${stat.documents}. Pages avec JSON-LD · ${stat.jsonLd}. Pages avec erreur de syntaxe JSON · ${stat.invalidJson}. Pages avec un paragraphe de 20 à 120 mots · ${stat.passages}. Pages avec référence externe potentielle · ${stat.sources}.</p>
  <p class="muted">Les refus peuvent être intentionnels. Ces observations ne garantissent ni accès réel, ni indexation, ni citation. La longueur des passages sert uniquement au repérage éditorial.</p>`
      : stat.total
        ? '<p>Signaux GEO inconnus pour cette capture. Relancer le crawl avec les règles 0.4.</p>'
        : '<p>Aucune URL dans le périmètre sélectionné.</p>'
  }`
      : ''
  const rows = model.rows
    .map(
      (row) => `<tr>
   <td><strong class="${row.priority}">${row.priority === 'info' ? 'Observation' : reportPriorities[row.priority]}</strong><br>${escape(row.url)}<br><small>${row.status === null ? 'Sans statut HTTP' : 'HTTP ' + escape(row.status)}</small></td>
   <td>${row.labels.length ? `<p>${escape(row.labels.join(' · '))}</p>` : model.showSeo ? '<p>Aucun constat priorisé</p>' : ''}
   ${row.detail ? '<p class="muted">' + escape(row.detail) + '</p>' : ''}
   ${row.actions.length ? '<ul>' + row.actions.map((a) => '<li>' + escape(a) + '</li>').join('') + '</ul>' : ''}</td></tr>`,
    )
    .join('')
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rapport d’audit${client} · ${escape(model.agency)}</title><style>${sheet}</style></head>
<body><header><p class="kicker">${escape(model.agency)}</p><h1>Rapport d’audit${client}</h1>
<p>${escape(model.site)}</p><p class="muted">${escape(model.created)} · Règles ${escape(model.rules)} · ${model.mode}</p>
<strong>${escape(model.coverage)}</strong><p>${escape(model.scope)}</p>${model.notes ? `<p>${escape(model.notes)}</p>` : ''}</header>
${model.summary ? `<h2>Synthèse</h2><div class="metrics">${model.summary.map(([k, n]) => `<p><strong>${n}</strong>${k}</p>`).join('')}</div>` : ''}
${geoSummary}
${model.showRows ? `<p class="muted">La priorité filtre les constats et les actions. Les totaux de synthèse et GEO portent sur le périmètre URL.</p>` : ''}
${model.showActions ? `<h2>Plan d’action</h2>${model.actions.length ? `<p class="muted">Actions pour les URL affichées, dans l’ordre des priorités.</p><ul>${model.actions.map(([action, n]) => `<li>${escape(action)} <strong>· ${n} URL</strong></li>`).join('')}</ul>` : '<p>Aucune action dans cette sélection.</p>'}` : ''}
${
  model.showRows
    ? `<h2>${model.showSeo ? (geo ? 'Constats SEO et GEO par URL' : 'Constats SEO par URL') : geo ? 'Constats GEO par URL' : 'Actions par URL'}</h2><p>URL affichées · ${model.rows.length} sur ${model.total}${model.rows.length < model.total ? ' · Tableau limité à ' + model.rows.length + ' lignes' : ''}</p>
${rows ? `<table><thead><tr><th>Priorité et URL</th><th>Observations${model.showActions ? ' et actions' : ''}</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>Aucune URL ne correspond à ces critères.</p>'}`
    : ''
}
<footer>Sillage · Rapport local. Les résultats décrivent les URL observées à la date du crawl. Les choix éditoriaux et les restrictions d’accès sont à valider avec le responsable du site.</footer></body></html>`
}
