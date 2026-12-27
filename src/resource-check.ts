// Images, feuilles de style et scripts du même site. Chacun est demandé une seule fois par
// crawl, juste après la première page qui l’appelle. Son contenu n’est jamais conservé.
import type robotsParser from 'robots-parser'
import { failureOf, isHtml, mediaType, redirectCodes } from './decode.ts'
import { blockedEngines } from './geo-collect.ts'
import { maxResources, type FoundResources } from './technical-collect.ts'
import type { Page, PageResource } from './types.ts'
import { resolveUrl } from './urls.ts'

type Reply = { status: number; headers: Record<string, string> }
type Options = {
  /** Pages déjà lues. Une reprise y retrouve les fichiers contrôlés, dans le même ordre. */
  pages: Page[]
  /** Absent quand robots.txt ne vaut que pour ce serveur. */
  rules?: ReturnType<typeof robotsParser>
  trusted: (url: string) => boolean
  allowed: (url: string) => boolean
  read: (url: string) => Promise<Reply>
  /** La visite se termine. Les fichiers restants sont comptés sans être demandés. */
  halted: () => boolean
  signal?: AbortSignal
  onResource?: (url: string) => void
}

const months = 'janfebmaraprmayjunjulaugsepoctnovdec'
/** Date HTTP sous une forme qui se compare, vide si elle est invalide. */
function httpDate(value: string) {
  const [, day, month = '-', year, time] =
    /^[a-z]{3}, ([0-9]{2}) ([a-z]{3}) ([0-9]{4}) ([0-9]{2}:[0-9]{2}:[0-9]{2}) gmt$/i.exec(value) ?? []
  const at = months.indexOf(month.toLowerCase())
  return at % 3 ? '' : year + String(10 + at / 3) + day + time
}

/** Une durée nulle, no-cache ou no-store obligent le navigateur à redemander le fichier. */
function cached(control: string, expires: string, date: string) {
  if (/(?:^|[ \t,])no-(?:cache|store)/i.test(control)) return false
  const age = /(?:^|[ \t,])max-age[ \t]*=[ \t]*"?([0-9]+)/i.exec(control)?.[1]
  if (age !== undefined) return /[1-9]/.test(age)
  // Une date passée ou égale à celle de la réponse sert à désactiver le cache.
  return httpDate(expires) > (httpDate(date) || httpDate(new Date().toUTCString()))
}

function describe(url: string, { status, headers }: Reply) {
  const value = (name: string) => (headers[name] ?? '').trim()
  const received = status >= 200 && status < 300
  const size = value('content-length')
  return {
    status,
    redirect: redirectCodes.has(status) ? (resolveUrl(headers.location, url)?.href ?? '') : '',
    bytes: received && /^[0-9]{1,15}$/.test(size) ? Number(size) : null,
    compressed: received && !/^(?:identity)?$/i.test(value('content-encoding')),
    cached: received && cached(value('cache-control'), value('expires'), value('date')),
    html: received && isHtml(mediaType(headers['content-type'])),
  }
}

// Un 429 demande de ralentir. Des 503 à la suite viennent sans doute d’un site surchargé.
// Les fichiers s’arrêtent là, les pages continuent et diront si le site répond encore.
const maxRefusals = 3

export function resourceChecker(options: Options) {
  const { pages, rules, trusted, allowed, read, halted, signal, onResource } = options
  const known = new Map<string, number>()
  for (const page of pages)
    for (const { url } of page.resources?.checked ?? []) known.set(url, known.size)
  let refusals = 0

  async function request(url: string, kind: PageResource['kind']): Promise<PageResource> {
    const file: PageResource = {
      url,
      kind,
      status: null,
      error: '',
      redirect: '',
      bytes: null,
      compressed: false,
      cached: false,
      html: false,
      blocked: rules ? blockedEngines(rules, url) : [],
    }
    if (!allowed(url)) return { ...file, error: 'robots' }
    try {
      onResource?.(url)
      return { ...file, ...describe(url, await read(url)) }
    } catch (error) {
      signal?.throwIfAborted()
      return { ...file, error: failureOf(error) }
    }
  }

  return async (page: Page, { files, external }: FoundResources) => {
    const checked: PageResource[] = []
    const used: number[] = []
    for (const [source, kind] of files) {
      let url = source
      // Une redirection mène au fichier réellement chargé. Il est contrôlé à son tour.
      while (
        trusted(url) &&
        !known.has(url) &&
        known.size < maxResources &&
        refusals < maxRefusals &&
        !halted()
      ) {
        const file = await request(url, kind)
        if (file.status === 429) refusals = maxRefusals
        else if (file.status === 503) refusals++
        // Un fichier sans réponse ne montre pas que le site va mieux.
        else if (file.status !== null) refusals = 0
        known.set(url, known.size)
        checked.push(file)
        url = file.redirect
      }
      const position = known.get(source)
      if (position !== undefined) used.push(position)
    }
    used.sort((a, b) => a - b)
    page.resources = { checked, used, unchecked: files.size - used.length, external }
  }
}
