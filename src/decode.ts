import { gunzipSync } from 'node:zlib'

export const maxBytes = 2 * 1024 * 1024
export class BodyError extends Error {}

export function checkEncoding(encoding: string | undefined, sitemap: boolean) {
  const value = encoding?.trim().toLowerCase()
  if (!value || value === 'identity') return
  if (sitemap && value === 'gzip') return
  throw new BodyError('Encodage de transport non pris en charge.')
}

export function checkSize(body: string | Uint8Array) {
  if (Buffer.byteLength(body) > maxBytes) throw new BodyError('Document de plus de 2 Mio.')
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
    encoding?.trim().toLowerCase() === 'gzip' ||
    /\.gz$/i.test(new URL(url).pathname) ||
    /^application\/(?:x-)?gzip(?:\s*;|$)/i.test(contentType)
  ) {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: maxBytes })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
        throw new BodyError('Sitemap décompressé de plus de 2 Mio.')
      throw new BodyError('Archive gzip invalide ou incomplète.')
    }
    if (bytes[0] === 0x1f && bytes[1] === 0x8b)
      throw new BodyError('Compression gzip imbriquée interdite.')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new BodyError('Sitemap invalide en UTF-8.')
  }
}
