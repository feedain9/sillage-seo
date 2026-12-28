// Noms annoncés par les clients qui ne donnent pas de titre lisible.
const names = new Map([
  ['claude-code', 'Claude Code'],
  ['codex-mcp-client', 'Codex'],
  ['paradev', 'Paradev'],
  ['pdev', 'Paradev'],
  ['sillage-cli', 'Terminal'],
])
const longest = 64
/** Visites d’agents gardées par site en ligne, et autant sur l’ensemble des serveurs. */
export const agentVisits = 20

/** Nom à afficher pour le client qui demande une visite. */
export function agentName(client: { name: string; title?: string } | undefined) {
  const name = client && (names.get(client.name) ?? (client.title || client.name))
  // Un caractère invisible, ou coupé en deux, changerait la lecture de toute la ligne.
  return name?.slice(0, longest).replace(/\p{C}/gu, '').trim() || 'Agent'
}

/** Nom lu dans un audit enregistré. native/src/history.rs applique la même règle. */
export const validAgent = (value: unknown) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= longest &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value)

/** Historique en groupes. Les visites d’agents qui se suivent sur un même site n’en forment qu’un. */
export function grouped<T extends { seed: string; agent?: string }>(entries: T[]) {
  const groups: T[][] = []
  const site = (entry: T) => entry.agent && new URL(entry.seed).origin
  for (const entry of entries) {
    const last = groups.at(-1)
    if (last && site(entry) && site(last[0]) === site(entry)) last.push(entry)
    else groups.push([entry])
  }
  return groups
}
