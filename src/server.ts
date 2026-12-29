// Préparer la visite d’un serveur de développement ou d’une préproduction, à partir des adresses
// saisies. Les pages prennent l’adresse publique du site dès qu’elle est connue, pour que l’audit
// se compare à celui du site en ligne.
import { locate, startUrl } from './address.ts'
import { BodyError, failureOf, isHtml, mediaType, redirectCodes } from './decode.ts'
import { emptyPage, extract } from './extract.ts'
import { transport } from './transport.ts'
import type { Server } from './types.ts'
import { mapping, resolveUrl } from './urls.ts'

export type Start = { seed: string; server?: Server }
/** Message destiné à la personne. Il ne reprend aucun détail de l’erreur réseau. */
export class ServerError extends Error {}
/** Le site n’a rien laissé lire sans le bon mot de passe. */
export class LockedError extends ServerError {}

/** Ce qu’il faut vérifier quand un serveur ne répond pas. */
export function silence({ origin, network }: Server, error: unknown) {
  // Le certificat d’un serveur local n’est pas contrôlé. Un échec TLS vient alors du protocole.
  if (network === 'local')
    return new ServerError(
      `${origin} ne répond pas. Démarre le serveur, ou vérifie le port et le choix entre http et https.`,
    )
  return new ServerError(
    failureOf(error) === 'tls'
      ? `Le certificat HTTPS de ${origin} n’est pas vérifiable.`
      : `${origin} ne répond pas. Vérifie l’adresse et ta connexion.${network === 'private' ? ' Sur un réseau privé, macOS demande aussi l’autorisation Réseau local.' : ''}`,
  )
}

/** Le serveur a répondu au début de la visite, puis il a disparu. Cette adresse l’a peut-être fait tomber. */
export function departure({ origin }: Server, address: string) {
  const { pathname, search } = new URL(address)
  return new ServerError(
    `${origin} ne répond plus depuis ${pathname + search}. Redémarre le serveur, puis reprends ou relance le crawl.`,
  )
}

/** Le site attend un mot de passe, ou refuse celui qui vient de lui être envoyé. */
export function locked(origin: string, sent: boolean) {
  return new LockedError(
    sent
      ? `${origin} refuse cet identifiant ou ce mot de passe (HTTP 401).`
      : `${origin} demande un mot de passe (HTTP 401).`,
  )
}

/** Vérifier un identifiant avant de l’envoyer. Sur Internet, il ne part que par HTTPS. */
export function checkLogin(login: string, { origin, network }: Server) {
  if (login.length > 1000 || !/^[^:\0-\x1f\x7f]+:[^\0-\x1f\x7f]+$/.test(login))
    throw new ServerError('Indique un identifiant et un mot de passe.')
  if (network === 'public' && !origin.startsWith('https:'))
    throw new ServerError(
      `${origin} n’est pas en HTTPS. Le mot de passe passerait en clair sur Internet.`,
    )
}

const path = (url: URL) => url.pathname.replace(/\/$/, '')

/** Vérifier que le serveur répond. La canonique de sa page de départ annonce souvent le site. */
async function publicOrigin(server: Server, start: string, signal?: AbortSignal, login?: string) {
  const { origin, network } = server
  const { home } = mapping(origin, server)
  const { read } = transport({ trusted: () => true, reasons: new Set(), signal, network, login })
  let url = origin + start
  for (let hop = 0; hop <= 5; hop++) {
    const reply = await read(url, 'html').catch((error) => {
      signal?.throwIfAborted()
      // Trop lourde ou mal encodée, la page vient quand même d’un serveur qui répond.
      if (!(error instanceof BodyError)) throw silence(server, error)
    })
    if (!reply) return
    const { status, headers, body } = reply
    if (status === 401) throw locked(origin, !!login)
    if (status === 403)
      throw new ServerError(`${origin} refuse l’accès à la page de départ (HTTP 403).`)
    if (redirectCodes.has(status)) {
      const target = resolveUrl(headers.location, url)
      if (!target) return
      const next = home(target)
      if (next === target || target.protocol !== new URL(origin).protocol)
        throw new ServerError(
          `${origin} redirige vers ${target.origin}. Indique cette adresse, ou corrige la configuration du serveur.`,
        )
      url = next.href
      continue
    }
    if (status !== 200 || !isHtml(mediaType(headers['content-type'] ?? 'text/html'))) return
    const page = emptyPage(url, 0)
    extract(page, body, origin, new Set())
    const canonical = URL.parse(page.canonical)
    if (!canonical || home(canonical) !== canonical || path(canonical) !== path(new URL(url))) return
    try {
      return startUrl(canonical.href).origin
    } catch {
      return
    }
  }
}

/** Dernière étape avant la visite. Un serveur local ou privé reçoit ici sa première requête. */
export async function open(
  server: Server,
  url?: string,
  signal?: AbortSignal,
  login?: string,
): Promise<Start> {
  if (login) checkLogin(login, server)
  const start = resolveUrl(url ?? server.origin)
  if (!start) throw new ServerError('Une URL HTTP ou HTTPS sans identifiants est requise.')
  const asked = start.pathname + start.search
  const alone = mapping(server.origin, server).home(start) !== start
  if (!alone) startUrl(start.href)
  else if (server.network === 'public')
    throw new ServerError('Le serveur et le site ont la même adresse. Garde seulement celle du site.')
  // Sur Internet, seul robots.txt autorise une lecture. La visite commence par lui.
  const site =
    server.network === 'public' ? undefined : await publicOrigin(server, asked, signal, login)
  if (!alone) return { seed: start.href, server }
  return site
    ? { seed: site + asked, server: { ...server, declared: true } }
    : { seed: server.origin + asked, server }
}

/** Origine seule, sans chemin. Le site et son serveur gardent les mêmes chemins. */
export function serverOrigin(raw: string) {
  const url = resolveUrl(raw)
  if (!url || url.href !== url.origin + '/')
    throw new Error('Indique l’adresse du serveur sans chemin, par exemple http://localhost:3000.')
  return url.origin
}

/**
 * La visite suspendue répond à cette demande. Elle garde alors son départ. La canonique qui l’a donné
 * a pu changer depuis, ou la page de départ tomber en panne.
 */
export function continues({ seed, server }: Start, url: string, address?: string) {
  const asked = resolveUrl(url)
  const place = resolveUrl(address ?? url)
  if (!asked || !place) return false
  if (!server) return address === undefined && asked.href === seed
  const { home } = mapping(new URL(seed).origin, server)
  return home(place) !== place && home(asked).href === seed
}

/** Départ d’une visite. address est le serveur qui répond à la place de url. */
export async function target(
  url: string,
  address?: string,
  signal?: AbortSignal,
  login?: string,
): Promise<Start> {
  if (address !== undefined) return open(await locate(serverOrigin(address)), url, signal, login)
  let server
  try {
    server = await locate(url)
  } catch (error) {
    // Un site public injoignable garde son diagnostic habituel, établi pendant la visite.
    try {
      return { seed: startUrl(url).href }
    } catch {
      throw error
    }
  }
  return server.network === 'public' ? { seed: url } : open(server, url, signal, login)
}
