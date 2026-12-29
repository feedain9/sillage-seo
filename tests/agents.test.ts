import assert from 'node:assert/strict'
import test from 'node:test'
import { agentName, grouped, validAgent } from '../src/agents.ts'
import { followers, latest, opening, pickReference } from '../src/reference.ts'

test('Un agent garde le nom que la personne lui connaît, quoi que son client annonce', () => {
  const long = 'A'.repeat(63)
  for (const [client, name] of [
    [{ name: 'claude-code', title: 'Claude Code CLI' }, 'Claude Code'],
    [{ name: 'codex-mcp-client' }, 'Codex'],
    [{ name: 'sillage-cli' }, 'Terminal'],
    [{ name: 'autre-client', title: 'Autre client' }, 'Autre client'],
    [{ name: 'autre-client', title: '' }, 'autre-client'],
    [{ name: 'constructor' }, 'constructor'],
    [{ name: ' \u202e\u0007\n ' }, 'Agent'],
    [{ name: 'fr\u200bappe\u202e' }, 'frappe'],
    // Un émoji coupé en deux ne serait plus du texte pour le moteur Rust.
    [{ name: long + '🐸' }, long],
    [{ name: 'A'.repeat(500) }, 'A'.repeat(64)],
    [undefined, 'Agent'],
  ] as const) {
    assert.equal(agentName(client), name)
    assert.ok(validAgent(name), name)
  }
  for (const name of ['', 'a\nb', 'a\u0085b', 'A'.repeat(65), 12, null])
    assert.ok(!validAgent(name), String(name))
})

test('Les visites d’agents qui se suivent sur un même site forment un groupe', () => {
  const [site, other] = ['https://exemple.test/', 'https://exemple.test.autre.test/']
  const visit = (id: number, seed: string, agent?: string) => ({ id, seed, agent })
  const ids = grouped([
    visit(9, site, 'Codex'),
    visit(8, site + 'blog', 'Claude Code'),
    visit(7, other, 'Codex'),
    visit(6, site, 'Codex'),
    visit(5, site),
    visit(4, site),
    visit(3, site, 'Codex'),
  ]).map((group) => group.map(({ id }) => id))
  assert.deepEqual(ids, [[9, 8], [7], [6], [5], [4], [3]])
  assert.deepEqual(grouped([]), [])
})

test('La référence est le site en ligne, puis un audit assez large, puis le plus récent', () => {
  const [near, far] = ['http://localhost:3000', 'http://localhost:4000']
  const short = { total: 5 }
  const pick = (others: { total: number; server?: string; list?: boolean }[], server?: string) => {
    const found = pickReference(others, { total: 20, server })
    return found && others.indexOf(found)
  }
  assert.equal(pick([]), undefined)
  assert.equal(pick([{ total: 20 }, { total: 90 }]), 0)
  assert.equal(pick([short, { total: 20 }]), 1)
  // La moitié des pages suffit. Un site qui a grandi garde sa dernière visite.
  assert.equal(pick([{ total: 10 }, { total: 20 }]), 0)
  assert.equal(pick([short, { total: 9 }]), 0)
  // Une liste n’a suivi aucun lien, même si elle compte autant de pages.
  const list = { total: 20, list: true }
  assert.equal(pick([list, { total: 20 }]), 1)
  assert.equal(pick([list, short]), 0)
  // Faute de mieux, une visite courte du site en ligne vaut plus qu’un serveur.
  assert.equal(pick([{ total: 20, server: near }, short], near), 1)
  assert.equal(pick([{ total: 20, server: far }, short, { total: 20, server: near }], near), 1)
  assert.equal(
    pick(
      [
        { ...short, server: near },
        { total: 20, server: near },
      ],
      near,
    ),
    1,
  )
  assert.equal(pick([{ total: 20, server: far }], near), undefined)
  assert.equal(pick([{ total: 20, server: near }]), undefined)
  // Rien ne se compare entre une visite qui a exécuté les scripts et une autre. Mieux vaut un serveur.
  const [read, executed] = [{ total: 20 }, { total: 20, javascript: true }]
  assert.equal(pickReference([read, executed], executed), executed)
  assert.equal(pickReference([executed, { ...read, javascript: false }], read)?.javascript, false)
  assert.equal(pickReference([executed], read), undefined)
  const local = { ...executed, server: near }
  assert.equal(pickReference([read, local], local), local)
})

test('La vérification d’un agent ne remplace pas un audit plus parlant', () => {
  const [server, agent] = ['http://localhost:3000', 'Codex']
  const [seed, other] = ['https://exemple.test/', 'https://autre.test/']
  type Saved = {
    total: number
    seed?: string
    partial?: boolean
    server?: string
    agent?: string
    list?: boolean
  }
  const pick = (visits: Saved[], allowed?: number) => {
    const entries = visits.map((visit) => ({ seed, ...visit }))
    return entries.indexOf(latest(entries, allowed)!)
  }
  const own = { total: 100 }
  const cut = (total: number, by?: string) => ({ total, partial: true, agent: by })
  assert.equal(latest([]), undefined)
  // Trois pages ou un serveur ne disent pas où en est le site. Une visite entière, si.
  assert.equal(pick([cut(3, agent), own]), 1)
  assert.equal(pick([{ total: 100, server, agent }, own]), 1)
  assert.equal(pick([{ total: 100, agent }, own]), 0)
  assert.equal(pick([cut(50, agent), own]), 0)
  // Relire presque toutes les pages d’un petit site, sans leurs liens, ne l’explore pas.
  const some = (total: number, by?: string) => ({ ...cut(total, by), list: true })
  assert.equal(pick([some(90, agent), own]), 1)
  assert.equal(pick([some(9, agent), some(9, agent)]), 0)
  assert.equal(pick([some(9, agent), some(9)]), 0)
  assert.equal(pick([cut(9, agent), some(9, agent)]), 0)
  assert.equal(pick([some(3), own]), 0)
  // Le site a rétréci. Une page sans lien vers les autres ne dit rien de tel.
  assert.equal(pick([{ total: 40, agent }, own]), 0)
  assert.equal(pick([{ total: 1, agent, seed: seed + 'offre' }, own]), 1)
  assert.equal(pick([{ total: 60, agent, seed: seed + 'blog' }, own]), 0)
  // Un petit site dont une page échoue est lu en entier, même loin de la limite.
  assert.equal(pick([cut(12, agent), cut(12)], 100), 0)
  assert.equal(pick([cut(40, agent), cut(5)], 100), 0)
  // L’agent a lu tout ce que le projet permet. Un vieil audit plus large ne passe plus devant.
  assert.equal(pick([cut(100, agent), { total: 1000 }], 100), 0)
  assert.equal(pick([cut(100, agent), { total: 1000 }]), 1)
  // Le choix de la personne l’emporte toujours.
  assert.equal(pick([cut(3), { total: 100, agent }]), 0)
  assert.equal(pick([{ total: 3, server }, own]), 0)
  // Sans autre audit, la dernière vérification vaut mieux que rien.
  assert.equal(pick([cut(3, agent)]), 0)
  assert.equal(
    pick([
      { total: 9, server, agent },
      { total: 9, server, agent },
    ]),
    0,
  )

  const site = (seed: string, visit: Saved) => ({ ...visit, seed })
  const entries = [site(seed, cut(3, agent)), site(other, own), site(seed + 'blog', own)]
  assert.equal(opening(entries), entries[2])
  assert.equal(opening(entries.slice(0, 2)), entries[0])
  assert.equal(opening([]), undefined)
})

test('Un audit sans référence en sert à ceux qui l’ont suivi', () => {
  const [near, far] = ['http://localhost:3000', 'http://localhost:4000']
  const seed = 'https://exemple.test/'
  // De la plus récente à la plus ancienne, numérotées comme dans l’historique.
  const after = (id: number, visits: { seed?: string; server?: string; javascript?: boolean }[]) => {
    const entries = visits.map((visit, i) => ({ id: visits.length - i, seed, total: 20, ...visit }))
    return followers(entries, id).map((entry) => entry.id)
  }
  assert.deepEqual(after(1, []), [])
  assert.deepEqual(after(1, [{}]), [])
  assert.deepEqual(after(1, [{}, {}, {}]), [3, 2])
  assert.deepEqual(after(2, [{}, {}, {}]), [])
  assert.deepEqual(after(1, [{ seed: seed + 'blog' }, {}]), [])
  // Le site en ligne sert de référence à un serveur, jamais l’inverse.
  assert.deepEqual(after(1, [{ server: near }, {}]), [2])
  assert.deepEqual(after(1, [{ server: near }, {}, { server: near }]), [3])
  assert.deepEqual(after(2, [{ server: near }, { server: near }, { server: far }]), [3])
  // Un audit plus ancien de l’autre mode ne compte pas, et ses visites non plus.
  const javascript = true
  assert.deepEqual(after(1, [{ javascript }, {}]), [])
  assert.deepEqual(after(2, [{}, { javascript }, { javascript }, {}]), [3])
})
