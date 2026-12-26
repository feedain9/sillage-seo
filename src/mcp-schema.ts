import { z } from 'zod'
import { families, maxResults, queryLabels, sortFields, type PageFilter } from './query-engine.ts'

export function result(data: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data }
}

export const count = z.int().min(0)
export const pagination = {
  offset: count.optional().describe('Reprendre avec nextOffset.'),
  limit: z.int().min(1).max(maxResults).optional().describe('20 par défaut.'),
}
export const status = z.int().min(100).max(999)
export const pathPrefix = z.string().startsWith('/').max(4096).optional().describe('Par exemple /blog/')
export const identifier = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .describe('Identifiant (p3), URL ou chemin exact dans la capture.')

const term = z.string().trim().min(1).max(300).optional()
const keys = Object.keys(queryLabels) as PageFilter[]
const filters = z.array(z.enum(keys)).min(1).max(24).optional()
// La liste des valeurs figure déjà dans filters. Le serveur les contrôle sans la répéter.
const sameFilters = z
  .array(z.string().refine((key) => Object.hasOwn(queryLabels, key), 'Filtre inconnu.'))
  .min(1)
  .max(24)
  .optional()

export const pageQuery = {
  ...pagination,
  filters: filters.describe(
    'Toutes ces conditions. title, description, h1, canonical désignent des champs manquants. duplicate vise les titres.',
  ),
  anyFilters: sameFilters.describe('Au moins une. Mêmes valeurs que filters.'),
  exclude: sameFilters.describe('Aucune. Mêmes valeurs que filters.'),
  status: z.array(status).min(1).max(50).optional().describe('Codes HTTP acceptés.'),
  linksToStatus: z
    .array(status)
    .min(1)
    .max(50)
    .optional()
    .describe('La page a un lien interne vers l’un de ces codes HTTP.'),
  family: z.enum(families).optional(),
  pathPrefix,
  urlContains: term,
  titleContains: term,
  descriptionContains: term,
  h1Contains: term,
  text: term.describe('Dans les URL, titres, descriptions et H1.'),
  htmlOnly: z.boolean().optional().describe('Réponses HTML 200 lisibles.'),
  inSitemap: z.boolean().optional(),
  minDepth: count.optional(),
  maxDepth: count.optional(),
  minWords: count.optional(),
  maxWords: count.optional(),
  minIncoming: count.optional(),
  maxIncoming: count.optional(),
  minOutgoing: count.optional(),
  maxOutgoing: count.optional(),
  minTitleLength: count.optional(),
  maxTitleLength: count.optional(),
  minDescriptionLength: count.optional(),
  maxDescriptionLength: count.optional(),
  minH1Count: count.optional(),
  maxH1Count: count.optional(),
  orderBy: z.enum(sortFields).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
}
