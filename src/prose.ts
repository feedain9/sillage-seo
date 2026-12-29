// Mots du texte courant d’une page, pour trouver où un lien interne manque. Chaque mot est réduit à 24 bits
// et le texte n’est jamais gardé. Le même calcul existe dans native/src/prose.rs.
import tables from './audit-tables.json' with { type: 'json' }
import { hash, mix } from './similarity.ts'

/** Mots gardés par page, sans les mots courants. */
export const maxProse = 2000
/** Place des relevés d’un audit, en plus de celle de ses pages. Au-delà, une page n’en a plus. */
export const proseBudget = 16 * 1024 * 1024

const list = (names: string) => new Set(names.split(' '))
/** Balises qui n’interrompent pas une phrase. */
export const inline = list(tables.prose.inline)
/** Balises dont le texte ne peut pas recevoir de lien, ou en porte déjà un. */
export const silent = list(tables.prose.silent)
const common = list(Object.values(tables.prose.common).join(' '))

/** Sans accent, sans ligature ni marque de pluriel. */
export const stem = (word: string) =>
  word
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae')
    .replace(/(?<=.{3})[sx]$/u, '')

export type Word = { term: string; start: number; end: number }
// Espace, apostrophe, guillemet et trait d’union relient deux mots. Le reste de la ponctuation les sépare.
const breaks = /[^\p{L}\p{N}\p{M}\s'’ʼ"“”„«»&®™©‐‑-]|(?:^|\s)-|-(?:\s|$)/gu
const wording = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
/** Une élision, comme dans « l’atelier », fait partie des mots courants. */
const elided = /^\p{L}{1,2}['’ʼ]/u
/** Caractères invisibles, souvent posés au milieu d’un mot long pour le couper en fin de ligne. */
export const visible = (text: string) =>
  text.normalize('NFC').replace(/[\u0085\u00ad\u200b-\u200d\u2060\ufeff]/g, '')

/** Passages d’un texte visible, sans ses mots courants. */
export function* passages(text: string): Generator<Word[]> {
  let passage: Word[] = []
  let start = 0
  function* read(end: number) {
    for (const { 0: word, index } of text.slice(start, end).matchAll(wording)) {
      const [from, to] = [start + index, start + index + word.length]
      if (!common.has(word.toLowerCase()) && !elided.test(text.slice(from, to + 1)))
        passage.push({ term: stem(word), start: from, end: to })
    }
    if (passage.length) yield passage
    passage = []
  }
  for (const { 0: found, index } of text.matchAll(breaks)) {
    yield* read(index)
    start = index + found.length
  }
  yield* read(text.length)
}

/** Chiffres d’un mot en base 64, sans caractère à protéger dans du JSON. */
export const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
/** Quatre caractères par mot. */
export function code(term: string) {
  const bits = mix(hash(term)[0]) >>> 8
  return (
    alphabet[bits >>> 18] +
    alphabet[(bits >>> 12) & 63] +
    alphabet[(bits >>> 6) & 63] +
    alphabet[bits & 63]
  )
}

/** Relevé d’un texte, un point entre deux passages. Un mot seul n’y sert à rien. */
export function prose(text: string) {
  const kept: string[] = []
  let left = maxProse
  for (const passage of passages(visible(text))) {
    const words = passage.slice(0, left)
    if (words.length < 2) continue
    kept.push(words.map(({ term }) => code(term)).join(''))
    left -= words.length
    if (left < 2) break
  }
  return kept.join('.')
}
/** Place prise par ces pages. La dernière perd son relevé quand il n’y tient plus. */
export function fitProse(page: { prose?: string }, spent: number) {
  if (page.prose && spent + page.prose.length > proseBudget) delete page.prose
  return spent + (page.prose?.length ?? 0)
}
/** Un relevé que Sillage a pu écrire. */
export const validProse = (value: unknown) =>
  typeof value === 'string' &&
  value.length <= 4 * maxProse + maxProse / 2 - 1 &&
  /^(?:(?:[A-Za-z0-9_-]{4}){2,}(?:\.(?:[A-Za-z0-9_-]{4}){2,})*)?$/.test(value)
