import type { Readable } from 'node:stream'

/**
 * Lignes reçues par un tube. readline couperait aussi à U+2028, que JSON laisse tel quel et qu’un texte
 * collé dans une page contient parfois.
 */
export async function* lines(stream: Readable) {
  let line = ''
  for await (const chunk of stream.setEncoding('utf8')) {
    const [first, ...others] = (chunk as string).split('\n')
    line += first
    for (const next of others) {
      yield line
      line = next
    }
  }
}
