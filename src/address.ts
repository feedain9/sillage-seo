// Adresses que Sillage peut contacter. Un site en ligne reste sur Internet. Un serveur local ou
// une préproduction garde le réseau où il a été trouvé, même si son nom change de réponse DNS.
import { lookup, type LookupAddress } from 'node:dns'
import * as dns from 'node:dns/promises'
import { isIP, type LookupFunction } from 'node:net'
import ipaddr from 'ipaddr.js'
import type { Network, Server } from './types.ts'
import { hostOf, resolveUrl } from './urls.ts'

export const networks = ['local', 'private', 'public'] as const satisfies Network[]
const privateRanges = new Set(['private', 'uniqueLocal', 'carrierGradeNat'])

/** null pour une adresse qui n’est jamais contactée, comme 169.254.169.254. */
function networkOf(address: string): Network | null {
  if (!isIP(address) || address.includes('%')) return null
  const ip = ipaddr.parse(address)
  const range = ip.range()
  if (range === 'loopback') return 'local'
  if (privateRanges.has(range)) return 'private'
  // Refuse mapped IPv4, translation prefixes and IPv6 outside global unicast 2000::/3.
  return range === 'unicast' && (ip.kind() === 'ipv4' || ip.toByteArray()[0] >> 5 === 1)
    ? 'public'
    : null
}

/** Réponses DNS utilisables sur ce réseau. Une seule réponse non publique écarte un site en ligne. */
export function reachable(records: LookupAddress[], network: Network): LookupAddress[] {
  const found = records.filter((record) => networkOf(record.address) === network)
  return network === 'public' && found.length < records.length ? [] : found
}

/** Un nom qui mène à la fois à Internet et à un réseau privé est refusé. */
export function networkOfName(records: LookupAddress[]): Network | null {
  const found = new Set(records.map((record) => networkOf(record.address)))
  if (found.has('public')) return found.size === 1 ? 'public' : null
  return networks.find((network) => found.has(network)) ?? null
}

// Ces noms désignent toujours cet ordinateur. Aucun serveur DNS n’est interrogé.
const localName = (host: string) => /^(?:.+\.)?localhost\.?$/i.test(host)
// L’ordre du système, donc celui des navigateurs. Certains serveurs n’écoutent que sur ::1.
const loopback: LookupAddress[] = [
  { address: '::1', family: 6 },
  { address: '127.0.0.1', family: 4 },
]

// Validate the answers *inside* the socket's lookup. There is no second DNS resolution
// between the check and the connection. Node keeps the original hostname for TLS.
export const lookupIn =
  (network: Network): LookupFunction =>
  (hostname, options, done) => {
    const answer = (error: Error | null, records: LookupAddress[]) => {
      const found = error ? [] : reachable(records, network)
      if (!found.length) return done(error ?? new Error('Adresse hors du réseau autorisé.'), '')
      if (options.all) return done(null, found)
      done(null, found[0].address, found[0].family)
    }
    if (network === 'local' && localName(hostname)) setImmediate(answer, null, loopback)
    else lookup(hostname, { all: true }, answer)
  }

export function startUrl(seed: string): URL {
  const url = resolveUrl(seed)
  if (!url) throw new Error('Une URL HTTP ou HTTPS sans identifiants est requise.')
  const host = hostOf(url)
  // Literal IPs bypass Node's DNS callback.
  if (
    isIP(host)
      ? networkOf(host) !== 'public'
      : !host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host)
  ) {
    throw new Error('Seules les adresses publiques sont autorisées.')
  }
  return url
}

const resolveName = (host: string) => dns.lookup(host, { all: true })

/** Trouver le réseau d’un serveur. Aucune requête ne lui est envoyée. */
export async function locate(raw: string, resolve = resolveName): Promise<Server> {
  const url = resolveUrl(raw)
  if (!url) throw new Error('Une URL HTTP ou HTTPS sans identifiants est requise.')
  // Beaucoup de serveurs affichent 0.0.0.0 au démarrage pour dire « toutes les interfaces ».
  if (/^(?:0\.0\.0\.0|\[::\])$/.test(url.hostname)) url.hostname = 'localhost'
  const host = hostOf(url)
  let network: Network | null
  if (localName(host)) network = 'local'
  else if (isIP(host)) network = networkOf(host)
  else {
    const records = await resolve(host).catch(() => [])
    if (!records.length) throw new Error(`Aucun serveur trouvé à l’adresse ${host}.`)
    network = networkOfName(records)
  }
  if (!network) throw new Error('Cette adresse ne peut pas être explorée.')
  return { origin: url.origin, network }
}

/** Adresse de départ d’une visite faite sur un serveur, celle du site en ligne ou la sienne. */
export function servedUrl(seed: string, { origin, network }: Server): URL {
  const url = resolveUrl(seed)
  const server = resolveUrl(origin)
  const host = server ? hostOf(server) : ''
  // Une adresse IP ou localhost ne passe pas par le DNS, qui contrôle les autres noms.
  const known = localName(host) ? 'local' : isIP(host) ? networkOf(host) : network
  if (server?.origin !== origin || !networks.includes(network) || known !== network)
    throw new Error('Adresse du serveur invalide.')
  return url?.origin === origin ? url : startUrl(seed)
}
