// Empreinte SimHash sur 64 bits. Chaque suite de trois mots vote pour ou contre chaque bit.
// Deux textes qui partagent presque toutes leurs suites ont presque tous leurs bits en commun.
// Le même calcul existe dans native/src/similarity.rs.
export const minWords = 50
export const maxDistance = 6
const maxWords = 20_000
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\u002d]*/gu

const encoder = new TextEncoder()
// Les deux moitiés de l’empreinte partent d’une valeur différente et lisent les mêmes octets.
export function hash(word: string): [number, number] {
  let a = 0x811c9dc5
  let b = 0x9747b28c
  for (const byte of encoder.encode(word)) {
    a = Math.imul(a ^ byte, 0x01000193)
    b = Math.imul(b ^ byte, 0x01000193)
  }
  return [a, b]
}
/** Résumé d’un ensemble de lignes, sans tenir compte de leur ordre. */
export const digest = (lines: string[]) =>
  hash(lines.toSorted().join('\n'))
    .map((half) => (half >>> 0).toString(36))
    .join('-')
const rotate = (h: number, n: number) => (h << n) | (h >>> (32 - n))
export function mix(h: number) {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return h ^ (h >>> 16)
}

export function fingerprint(text: string): string {
  const hashes: [number, number][] = []
  for (const [word] of text.toLowerCase().matchAll(words)) {
    hashes.push(hash(word))
    if (hashes.length === maxWords) break
  }
  if (hashes.length < minWords) return ''
  const votes = new Uint32Array(64)
  const total = hashes.length - 2
  for (let i = 0; i < total; i++) {
    const [first, second, third] = [hashes[i], hashes[i + 1], hashes[i + 2]]
    for (let half = 0; half < 2; half++) {
      const bits = mix(first[half] ^ rotate(second[half], 11) ^ rotate(third[half], 22))
      for (let bit = 0; bit < 32; bit++) votes[half * 32 + bit] += (bits >>> bit) & 1
    }
  }
  return [0, 32]
    .map((start) => {
      let half = 0
      for (let bit = 0; bit < 32; bit++) if (2 * votes[start + bit] > total) half |= 1 << bit
      return (half >>> 0).toString(16).padStart(8, '0')
    })
    .join('')
}

function ones(n: number) {
  n -= (n >>> 1) & 0x55555555
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333)
  return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
}
const half = (value: string, start: number) => parseInt(value.slice(start, start + 8), 16)
export function distance(a: string, b: string) {
  return ones(half(a, 0) ^ half(b, 0)) + ones(half(a, 8) ^ half(b, 8))
}

/** Un voisin suffit par empreinte. Six bits d’écart laissent au moins un octet identique sur huit. */
export function neighbours(values: string[]) {
  const unique = [...new Set(values)]
  const [high, low] = [0, 8].map((start) => unique.map((value) => half(value, start)))
  const found = new Map<string, { value: string; distance: number }>()
  for (let start = 0; start < 16; start += 2) {
    const buckets = new Map<string, number[]>()
    for (const [i, value] of unique.entries()) {
      const byte = value.slice(start, start + 2)
      const bucket = buckets.get(byte)
      if (bucket) bucket.push(i)
      else buckets.set(byte, [i])
    }
    // Chaque empreinte cherche dans tout son groupe, pas seulement parmi les précédentes.
    // Le résultat ne dépend donc pas de l’ordre de la visite.
    for (const bucket of buckets.values())
      for (const i of bucket) {
        if (found.has(unique[i])) continue
        for (const j of bucket) {
          const gap = ones(high[i] ^ high[j]) + ones(low[i] ^ low[j])
          if (gap > maxDistance || i === j) continue
          found.set(unique[i], { value: unique[j], distance: gap })
          if (!found.has(unique[j])) found.set(unique[j], { value: unique[i], distance: gap })
          break
        }
      }
  }
  return found
}
