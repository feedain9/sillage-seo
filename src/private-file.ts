import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { constants, open } from 'node:fs/promises'

/** Écrire un fichier lisible par la personne seule, même s’il en remplace un plus ouvert. */
export async function writePrivate(path: string, contents: string | Uint8Array) {
  const file = await open(path, 'wx', 0o600).catch((error) => {
    if (error.code !== 'EEXIST') throw error
    return emptied(path)
  })
  try {
    await file.writeFile(contents)
  } finally {
    await file.close()
  }
}

// Un fichier qui existe garde ses droits. Les réduire avant de le vider : refusé, il reste intact.
async function emptied(path: string) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT, 0o600)
  try {
    await file.chmod(0o600).catch(async () => {
      // Un disque réseau peut le refuser, même sur un fichier à soi. Continuer dans ce seul cas.
      if ((await file.stat()).uid !== process.getuid?.())
        throw new Error('Ce fichier appartient à un autre compte du Mac. Choisis un autre nom.')
    })
    await file.truncate()
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

/** Remplacer d’un coup un fichier de Sillage. Une coupure laisse l’ancien intact. */
export function replacePrivate(path: string, contents: string) {
  const draft = `${path}.${process.pid}.tmp`
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = constants
  try {
    const file = openSync(draft, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600)
    try {
      writeFileSync(file, contents)
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(draft, path)
  } catch (error) {
    rmSync(draft, { force: true })
    throw error
  }
}
