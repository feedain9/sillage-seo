// Tri de chaque site, dans un fichier à côté de l’historique. Chaque application a le sien.
// native/src/triage.rs lit et écrit le même.
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { replacePrivate } from './private-file.ts'
import { parseTriage, untouched, type Triage } from './triage.ts'

/** Taille du fichier, tous sites compris. */
const maxBytes = 32 * 1024 * 1024
const unreadable =
  'Le fichier tri.json, à côté de l’historique de Sillage, est illisible. Renomme-le pour repartir d’un tri vide.'

/** Fichier qui accompagne cet historique. */
export const triagePath = (history: string) => join(dirname(history), 'tri.json')

/** Sites triés, par origine. Un fichier abîmé se dit, il ne passe jamais pour un premier tri. */
function load(path: string): Record<string, unknown> {
  let file: number
  try {
    // Un lien ou un tube est refusé.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(unreadable)
  }
  try {
    const info = fstatSync(file)
    if (!info.isFile() || info.size > maxBytes) throw new Error()
    const sites = JSON.parse(readFileSync(file, 'utf8'))
    if (!sites || typeof sites !== 'object' || Array.isArray(sites)) throw new Error()
    return sites
  } catch {
    throw new Error(unreadable)
  } finally {
    closeSync(file)
  }
}

function originOf(seed: string) {
  const url = URL.parse(seed)
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('Adresse du site invalide.')
  return url.origin
}
function stored(sites: Record<string, unknown>, origin: string) {
  return Object.hasOwn(sites, origin) ? sites[origin] : undefined
}

/** Tri du site de cette adresse, ou undefined si la personne n’y a encore rien décidé. */
export function storedTriage(path: string, seed: string): Triage | undefined {
  const value = stored(load(path), originOf(seed))
  return value === undefined ? undefined : parseTriage(value)
}
export const readTriage = (path: string, seed: string) => parseTriage(storedTriage(path, seed))

/** Change dès que le fichier est remplacé. Vide s’il n’existe pas. */
function versionOf(path: string) {
  try {
    const { ino, mtimeNs, size } = lstatSync(path, { bigint: true })
    return [ino, mtimeNs, size].join()
  } catch {
    return ''
  }
}
/** problem dit pourquoi le tri manque, quand un fichier est illisible. */
export type Followed = { triage: Triage; problem?: string }
/**
 * Suit le tri d’un site, qu’une application peut modifier à tout moment. Le premier de ces fichiers qui
 * connaît le site l’emporte. Rien n’est relu, et le résultat reste le même objet, sans changement.
 */
export function followTriage(paths: string[], seed: string) {
  let version: string | undefined
  let found: Followed = { triage: untouched }
  function read(): Followed {
    try {
      for (const path of paths) {
        const triage = storedTriage(path, seed)
        if (triage) return { triage }
      }
      return { triage: untouched }
    } catch (error) {
      return { triage: untouched, problem: (error as Error).message }
    }
  }
  return () => {
    const current = paths.map(versionOf).join(' ')
    if (current !== version) found = read()
    version = current
    return found
  }
}

/** Remplacer le tri d’un site. Celui des autres reste tel quel. */
export function writeTriage(path: string, seed: string, triage: unknown) {
  const [sites, origin] = [load(path), originOf(seed)]
  // Un tri qu’on ne sait pas lire vient peut-être d’une version plus récente. Il ne se remplace pas.
  parseTriage(stored(sites, origin))
  const text = JSON.stringify({ ...sites, [origin]: parseTriage(triage) }) + '\n'
  if (Buffer.byteLength(text) > maxBytes) throw new Error('Le tri de tes sites est trop gros.')
  try {
    replacePrivate(path, text)
  } catch {
    throw new Error('Le tri n’a pas pu s’enregistrer. Vérifie la place libre sur le disque.')
  }
}
