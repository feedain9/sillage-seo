// Adresses écrites dans les pages. Ce module sert aussi à l’interface, sans aucune dépendance.
import type { Server } from './types.ts'

export function resolveUrl(raw: string | undefined, base?: string, home?: Home): URL | null {
  if (!raw?.trim() || raw.length > 4096) return null
  let url = URL.parse(raw, base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
  if (home) url = home(url)
  url.hash = ''
  return url.href.length <= 4096 ? url : null
}

/** Chemin à lire, accents compris. Mal encodé, il reste tel quel. */
export function pathText(url: string) {
  const { pathname, search } = new URL(url)
  return decodedText(pathname + search)
}
export function decodedText(path: string) {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

export const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** Personne ne peut détenir ce nom sur Internet. Le chercher ne révèle rien à un tiers. */
export function unowned(url: URL) {
  const host = hostOf(url)
  return (
    !host.includes('.') ||
    // Une adresse IPv4 prend toujours cette forme une fois lue. Une IPv6 ne contient aucun point.
    /^\d+(?:\.\d+){3}$|\.(?:test|localhost|local|internal|lan|home\.arpa)$/i.test(host)
  )
}

/** Adresse saisie par une personne ou un agent, souvent sans http ni https. */
export function typedUrl(raw: string) {
  const value = raw.trim()
  // localhost:3000 ressemble à un schéma, mais un port commence toujours par un chiffre.
  if (!/^[\p{L}\p{N}[]/u.test(value) || /^[a-z][\w+.-]*:(?!\d)/i.test(value)) return value
  // Un serveur de développement répond en http. Un site en ligne répond en https.
  const url = URL.parse('http://' + value)
  return (url && unowned(url) ? 'http://' : 'https://') + value
}

// Un serveur de développement emploie ces noms l’un pour l’autre.
const sameMachine = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/
const place = (url: URL) =>
  (sameMachine.test(url.hostname) ? 'localhost' : url.hostname) + ':' + url.port

/** Ramène au site une adresse écrite par le serveur. Les autres reviennent telles quelles. */
export type Home = (url: URL) => URL

/** Correspondance entre les adresses du site et celles du serveur qui répond à sa place. */
export function mapping(site: string, server?: Server) {
  if (!server) return { address: (url: string) => url, home: ((url) => url) as Home }
  const own = place(new URL(server.origin))
  const home: Home = (url) =>
    place(url) !== own || url.username || url.password
      ? url
      : new URL(site + url.pathname + url.search + url.hash)
  return { address: (url: string) => server.origin + url.slice(site.length), home }
}

/** L’adresse nomme elle-même un serveur, au lieu de suivre celui de la page. */
export const written = (raw: string) => /^[\0-\x20]*(?:https?:)?[\\/]{2}/i.test(raw)
