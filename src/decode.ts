import { gunzipSync } from 'node:zlib'

export const redirectCodes = new Set([301, 302, 303, 307, 308])
export const mediaType = (value = '') => value.split(';', 1)[0].trim().toLowerCase()
export const isHtml = (type: string) => type === 'text/html' || type === 'application/xhtml+xml'

export const maxBytes = 2 * 1024 * 1024
export class BodyError extends Error {}
/** Plafond de lecture atteint. Le document existe, mais sa fin reste inconnue. */
export class SizeError extends BodyError {}

/** Cause d’un échec de lecture, telle que la capture la conserve. */
export function failureOf(error: unknown) {
  if (error instanceof SizeError) return 'size'
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  return /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_(GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(
    code,
  )
    ? 'tls'
    : 'fetch'
}

export const isGzip = (encoding: string | undefined) => encoding?.trim().toLowerCase() === 'gzip'
export function checkEncoding(encoding: string | undefined, gzip: boolean) {
  const value = encoding?.trim().toLowerCase()
  if (!value || value === 'identity') return
  if (gzip && value === 'gzip') return
  throw new BodyError('Encodage de transport non pris en charge.')
}

export const oversized = (limit: number) =>
  new SizeError(`Document de plus de ${limit / 1024 / 1024} Mio.`)
export function checkSize(body: string | Uint8Array, limit = maxBytes) {
  if (Buffer.byteLength(body) > limit) throw oversized(limit)
}

// Le plafond porte sur la sortie. Une petite archive ne peut pas remplir la mémoire.
export function inflate(body: Uint8Array, tooLarge: string): Uint8Array {
  try {
    return gunzipSync(body, { maxOutputLength: maxBytes })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new SizeError(tooLarge)
    throw new BodyError('Archive gzip invalide ou incomplète.')
  }
}

// Le suffixe et l’en-tête peuvent désigner la même compression. Un seul passage dans zlib.
export function decodeXml(url: string, headers: Record<string, string>, body: string | Uint8Array) {
  checkSize(body)
  const encoding = headers['content-encoding'] ?? headers['Content-Encoding']
  checkEncoding(encoding, true)
  const contentType = headers['content-type'] ?? headers['Content-Type'] ?? ''
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
  if (charset && !/^utf-?8$/i.test(charset)) throw new BodyError('Sitemap attendu en UTF-8.')
  let bytes = typeof body === 'string' ? Buffer.from(body) : body
  if (
    isGzip(encoding) ||
    /\.gz$/i.test(new URL(url).pathname) ||
    /^application\/(?:x-)?gzip(?:\s*;|$)/i.test(contentType)
  ) {
    bytes = inflate(bytes, 'Sitemap décompressé de plus de 2 Mio.')
    if (bytes[0] === 0x1f && bytes[1] === 0x8b)
      throw new BodyError('Compression gzip imbriquée interdite.')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new BodyError('Sitemap invalide en UTF-8.')
  }
}
