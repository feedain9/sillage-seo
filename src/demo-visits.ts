import type { Entry } from './history.ts'

export const demoSeed = 'https://maison-orme.test/'
/** Les deux visites de la démonstration, la plus récente d’abord. Aucun historique ne les contient. */
export const demoVisits: Entry[] = [
  { id: 0, seed: demoSeed, created: '2026-12-18T10:00:00.000Z', total: 24 },
  { id: -1, seed: demoSeed, created: '2026-12-11T10:00:00.000Z', total: 24 },
]
