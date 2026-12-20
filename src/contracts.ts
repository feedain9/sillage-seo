export const checks = {
  links404: 'Liens internes vers des 404',
  linksBroken: 'Liens internes vers des erreurs HTTP',
  notFound: 'Pages en 404',
  broken: 'Erreurs HTTP',
  noindex: 'Pages en noindex',
  title: 'Titres manquants',
  description: 'Descriptions manquantes',
  h1: 'H1 manquants',
  canonical: 'Canoniques manquantes',
  redirects: 'Redirections',
} as const
export type Check = keyof typeof checks
export type LinkCheck = 'links404' | 'linksBroken'
export const isLinkCheck = (check: Check): check is LinkCheck =>
  check === 'links404' || check === 'linksBroken'
export const maxRuleBytes = 64 * 1024
export type Change = 'new' | 'persistent' | 'resolved' | 'unknown'
export type Difference = {
  source: string
  target: string
  change: Change
  before: number | null
  after: number | null
  reason: string
}
export type Comparison = {
  rows: Difference[]
  partial: boolean
  notes: string[]
  before: string | null
  after: string | null
  check: Check
  seed: string
}
export type Rule = { version: 1; name: string; check: Check; threshold: number }
export type Verdict = { status: 'pass' | 'fail' | 'unknown'; count: number; threshold: number }
export const defaultRule: Rule = {
  version: 1,
  name: 'Nouveaux liens vers des 404',
  check: 'links404',
  threshold: 0,
}
export function parseRule(input: unknown): Rule {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Règle JSON attendue.')
  const r = input as Record<string, unknown>
  if (Object.keys(r).some((k) => !['version', 'name', 'check', 'threshold'].includes(k)))
    throw new Error('Champ inconnu dans la règle.')
  if (r.version !== 1) throw new Error('Version de règle non prise en charge.')
  if (typeof r.check !== 'string' || !Object.hasOwn(checks, r.check))
    throw new Error('Contrôle inconnu.')
  if (
    typeof r.name !== 'string' ||
    !r.name.trim() ||
    r.name.length > 120 ||
    /[\u0000-\u001f]/.test(r.name)
  )
    throw new Error('Nom de règle invalide.')
  if (typeof r.threshold !== 'number' || !Number.isSafeInteger(r.threshold) || r.threshold < 0)
    throw new Error('Le seuil doit être un entier positif ou nul.')
  return { version: 1, name: r.name.trim(), check: r.check as Check, threshold: r.threshold }
}
