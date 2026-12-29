import { partialReasons } from './coverage.ts'
import { audit } from './audit.ts'
import {
  checks,
  isLinkCheck,
  type LinkCheck,
  parseRule,
  type Check,
  type Comparison,
  type Difference,
  type Rule,
  type Verdict,
} from './contracts.ts'
import { cleaner, outside, sameParameters, sameScope } from './scope.ts'
import { sealed, serverName } from './technical-server.ts'
import type { Crawl, Page } from './types.ts'

type Observation = Page | undefined
type Finding = Pick<Difference, 'change' | 'reason'>
const htmlChecks = new Set<Check>(['title', 'description', 'h1', 'canonical'])

function index(crawl: Crawl, origin: string) {
  const pages = new Map<string, Page>()
  for (const page of crawl.pages) {
    if (URL.parse(page.url)?.origin !== origin) throw new Error('URL hors du périmètre de l’audit.')
    if (pages.has(page.url)) throw new Error('Une URL est présente plusieurs fois dans le même audit.')
    pages.set(page.url, page)
  }
  return pages
}

function status(page: Observation) {
  return page?.error ? null : (page?.status ?? null)
}

function html(page: Observation): page is Page {
  return !!page && status(page) === 200 && /html/i.test(page.contentType)
}

function exhaustive(crawl: Crawl, source: Observation) {
  if (!html(source) || source.linksTruncated) return false
  // En 0.1 une limite globale ne précisait pas quelles listes de liens avaient été coupées.
  const legacy = !crawl.rulesVersion || crawl.rulesVersion === '0.1'
  return !(legacy && crawl.truncated && source.linksTruncated === undefined)
}

function recovery(code: number): Finding {
  if (code >= 200 && code < 300) return { change: 'resolved', reason: `La cible répond HTTP ${code}.` }
  return { change: 'unknown', reason: `HTTP ${code}, rétablissement non confirmé.` }
}

/**
 * Deux visites qui n’ignorent pas les mêmes paramètres écrivent un même lien de deux façons. Vrai quand
 * target, présent d’un seul côté, a peut-être son équivalent parmi les liens de l’autre.
 */
function rewritten(a: Crawl, b: Crawl) {
  if (sameParameters(a, b)) return () => false
  const [cleanA, cleanB] = [a, b].map(({ scope }) => {
    const clean = cleaner(scope?.ignore)
    return (url: string) => clean(new URL(url)).href
  })
  return (target: string, before: Set<string>, after: Set<string>) =>
    before.has(target)
      ? cleanB(target) !== target || [...after].some((url) => cleanA(url) === target)
      : cleanA(target) !== target || [...before].some((url) => cleanB(url) === target)
}

function linkRows(
  a: Crawl,
  b: Crawl,
  left: Map<string, Page>,
  right: Map<string, Page>,
  origin: string,
  check: LinkCheck,
) {
  const isError = (code: number | null) =>
    code !== null && (check === 'links404' ? code === 404 : code >= 400)
  const [beyondA, beyondB] = [outside(a), outside(b)]
  const other = rewritten(a, b)
  const rows: Difference[] = []
  for (const source of new Set([...left.keys(), ...right.keys()])) {
    const oldSource = left.get(source)
    const newSource = right.get(source)
    const oldLinks = new Set(oldSource?.links)
    const newLinks = new Set(newSource?.links)
    for (const target of new Set([...oldLinks, ...newLinks])) {
      if (URL.parse(target)?.origin !== origin) continue
      const oldTarget = left.get(target)
      const newTarget = right.get(target)
      const before = status(oldTarget)
      const after = status(newTarget)
      const had = oldLinks.has(target)
      const has = newLinks.has(target)
      const previousIssue = had && isError(before)
      const currentIssue = has && isError(after)
      // Une exclusion stable, par robots.txt ou par les réglages, reste en dehors du périmètre observé.
      const excluded =
        (oldTarget?.error === 'robots' && newTarget?.error === 'robots') ||
        (!oldTarget && !newTarget && beyondA(target) && beyondB(target))
      const unverified = has && after === null && !excluded
      if (!previousIssue && !currentIssue && !unverified) continue

      let finding: Finding
      if ((had && status(oldSource) === null) || (has && status(newSource) === null)) {
        finding = { change: 'unknown', reason: 'Source non vérifiée.' }
      } else if (had !== has && other(target, oldLinks, newLinks)) {
        finding = {
          change: 'unknown',
          reason: 'Lien écrit avec d’autres paramètres dans un des audits.',
        }
      } else if (!has) {
        finding = exhaustive(b, newSource)
          ? { change: 'resolved', reason: 'Lien retiré de la source.' }
          : { change: 'unknown', reason: 'Source non relue ou liste de liens incomplète.' }
      } else if (after === null) {
        finding = { change: 'unknown', reason: 'Cible non vérifiée dans le second audit.' }
      } else if (previousIssue) {
        finding = currentIssue
          ? {
              change: 'persistent',
              reason:
                before === after
                  ? `Même lien vers une cible toujours en ${after}.`
                  : `La cible reste en erreur (HTTP ${before} → ${after}).`,
            }
          : recovery(after)
      } else if (!had) {
        finding = exhaustive(a, oldSource)
          ? { change: 'new', reason: `Lien ajouté vers une cible en ${after}.` }
          : { change: 'unknown', reason: 'Source initiale absente ou liste de liens incomplète.' }
      } else if (before === null) {
        finding = { change: 'unknown', reason: 'Statut initial de la cible inconnu.' }
      } else {
        finding = { change: 'new', reason: `La cible de ce lien est passée en ${after}.` }
      }
      rows.push({ source, target, before, after, ...finding })
    }
  }
  return rows
}

function pageRows(
  a: Crawl,
  b: Crawl,
  left: Map<string, Page>,
  right: Map<string, Page>,
  check: Exclude<Check, LinkCheck>,
  changedExclusions: Set<string>,
) {
  // La même règle d'audit est recalculée sur les deux instantanés.
  const initial = new Set(audit(a).groups[check].map((p) => p.url))
  const current = new Set(audit(b).groups[check].map((p) => p.url))
  const excluded = check === 'noindex' && [a, b].some(sealed)
  const rows: Difference[] = []
  for (const target of new Set([...initial, ...current, ...changedExclusions])) {
    const previous = left.get(target)
    const next = right.get(target)
    const before = status(previous)
    const after = status(next)
    let finding: Finding
    if (changedExclusions.has(target)) {
      finding = {
        change: 'unknown',
        reason:
          previous?.error === 'robots'
            ? 'URL exclue par robots.txt dans le premier audit.'
            : 'URL exclue par robots.txt dans le second audit.',
      }
    } else if (before === null || after === null) {
      finding = {
        change: 'unknown',
        reason: before === null ? 'URL initiale non vérifiée.' : 'URL non relue.',
      }
    } else if (excluded) {
      finding = { change: 'unknown', reason: 'Toutes les pages d’un serveur portent noindex.' }
    } else if (htmlChecks.has(check) && (!html(previous) || !html(next))) {
      finding = { change: 'unknown', reason: 'Deux réponses HTML 200 sont nécessaires.' }
    } else if (!initial.has(target)) {
      finding = { change: 'new', reason: 'Anomalie apparue dans le second audit.' }
    } else if (current.has(target)) {
      finding = { change: 'persistent', reason: 'Anomalie présente dans les deux audits.' }
    } else if (
      check === 'broken' ||
      check === 'notFound' ||
      check === 'redirects' ||
      after < 200 ||
      after >= 300
    ) {
      finding = recovery(after)
    } else {
      finding = { change: 'resolved', reason: 'Anomalie absente sur la page relue.' }
    }
    const observed = observations[check]
    if (observed && finding.change !== 'unknown') {
      finding.reason =
        observed[Number(initial.has(target))] + ' → ' + observed[Number(current.has(target))]
    }
    rows.push({ source: '', target, before, after, ...finding })
  }
  return rows
}

const observations: Partial<Record<Check, [string, string]>> = {
  title: ['Titre présent', 'Titre absent'],
  description: ['Description présente', 'Description absente'],
  h1: ['H1 présent', 'H1 absent'],
  canonical: ['Canonique présente', 'Canonique absente'],
  noindex: ['Noindex non détecté', 'Noindex détecté'],
}

function coverage(crawl: Crawl, which: string) {
  const causes = partialReasons(crawl)
  const why = causes ? ' (' + causes + ')' : ''
  return 'Couverture partielle du ' + which + ' audit' + why + '.'
}

export function incomplete(crawl: Crawl) {
  return (
    crawl.truncated ||
    Boolean(crawl.reasons?.length) ||
    !crawl.pages.some((p) => status(p) !== null) ||
    crawl.pages.some((p) => p.linksTruncated || (p.error !== 'robots' && status(p) === null))
  )
}

/** Ce qui empêche deux audits de se répondre page à page, en phrases courtes. */
export function limits(a: Crawl, b: Crawl) {
  const notes: string[] = []
  if (a.sitemap?.url !== b.sitemap?.url)
    notes.push('Les deux crawls utilisent des sitemaps différents.')
  if (!sameScope(a, b)) notes.push('Les deux crawls ne devaient pas lire les mêmes pages.')
  if (!sameParameters(a, b)) notes.push('Les deux crawls n’ignorent pas les mêmes paramètres.')
  if (!a.mobile !== !b.mobile)
    notes.push(`Seul le ${a.mobile ? 'premier' : 'second'} crawl a lu la version mobile.`)
  if (incomplete(a)) notes.push(coverage(a, 'premier'))
  if (incomplete(b)) notes.push(coverage(b, 'second'))
  return notes
}

export function compare(a: Crawl, b: Crawl, check: Check): Comparison {
  if (!Object.hasOwn(checks, check)) throw new Error('Contrôle inconnu.')
  const seed = comparableSeed(a, b)
  const left = index(a, seed.origin)
  const right = index(b, seed.origin)
  const changedExclusions = new Set<string>()
  for (const url of new Set([...left.keys(), ...right.keys()])) {
    if ((left.get(url)?.error === 'robots') !== (right.get(url)?.error === 'robots')) {
      changedExclusions.add(url)
    }
  }
  const rows = isLinkCheck(check)
    ? linkRows(a, b, left, right, seed.origin, check)
    : pageRows(a, b, left, right, check, changedExclusions)

  const notes = limits(a, b)
  if (isLinkCheck(check) || htmlChecks.has(check)) {
    if (!a.pages.some(html)) notes.push('Aucune page HTML en HTTP 200 vérifiée dans le premier audit.')
    if (!b.pages.some(html)) notes.push('Aucune page HTML en HTTP 200 vérifiée dans le second audit.')
  }
  if (changedExclusions.size)
    notes.push('Les URL exclues par robots.txt diffèrent entre les deux audits.')
  if (rows.some((row) => row.change === 'unknown'))
    notes.push('Certains changements restent à vérifier.')
  const partial = notes.length > 0
  for (const [which, { server }] of [
    ['premier', a],
    ['second', b],
  ] as const)
    if (server) notes.push(`Le ${which} audit porte sur ${serverName(server)}.`)
  if (!a.created || !b.created) notes.push('Date manquante. Impossible de vérifier l’ordre des audits.')
  if ((a.rulesVersion ?? '0.1') !== (b.rulesVersion ?? '0.1')) {
    notes.push('Versions de collecte différentes. Les mêmes contrôles sont appliqués aux deux audits.')
  }
  if (a.limit !== undefined && b.limit !== undefined && a.limit !== b.limit) {
    notes.push('Les limites d’URL des deux audits sont différentes.')
  }
  return {
    rows,
    partial,
    notes,
    before: a.created ?? null,
    after: b.created ?? null,
    check,
    seed: a.seed,
  }
}

export function evaluate(diff: Comparison, rule: Rule): Verdict {
  const { threshold, check } = parseRule(rule)
  if (check !== diff.check)
    throw new Error('Le contrôle de la règle ne correspond pas à la comparaison.')
  const count = diff.rows.filter((row) => row.change === 'new').length
  const uncertain = diff.partial || diff.rows.some((row) => row.change === 'unknown')
  const status = count > threshold ? 'fail' : uncertain ? 'unknown' : 'pass'
  return { status, count, threshold }
}

export function comparableSeed(a: Crawl, b: Crawl) {
  const seed = URL.parse(a.seed)
  if (a.seed !== b.seed || !seed || !['http:', 'https:'].includes(seed.protocol)) {
    throw new Error('Les deux audits doivent avoir la même URL de départ.')
  }
  if (a.created && b.created && Date.parse(a.created) > Date.parse(b.created)) {
    throw new Error('Le premier audit est plus récent que le second. Inverse les deux audits.')
  }
  if (Boolean(a.javascript) !== Boolean(b.javascript)) {
    const [executed, read] = a.javascript ? ['premier', 'second'] : ['second', 'premier']
    throw new Error(
      `Le ${executed} audit a exécuté les scripts des pages, pas le ${read}. Choisis deux audits avec le même mode de rendu.`,
    )
  }
  return seed
}
