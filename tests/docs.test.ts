import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { agentVisits } from '../src/agents.ts'
import { createMcpServer } from '../src/mcp.ts'
import { maxList } from '../src/scope.ts'
import { maxResources } from '../src/technical-collect.ts'
import { auditRules, thresholds } from '../src/technical-rules.ts'
import { directory, memory } from './mcp-client.ts'

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const section = (text: string, title: string) => text.split(`\n## ${title}\n`)[1].split('\n## ')[0]
const codes = (text: string) => [...text.matchAll(/`([a-z0-9_]+)`/g)].map(([, code]) => code)

test('docs/audit.md cite chaque contrôle une fois, avec ceux de son thème', () => {
  const page = read('docs/audit.md')
  const cited = [...section(page, 'Contrôles par thème').matchAll(/^- \*\*.+$/gm)].flatMap(([line]) => {
    // Un code inconnu entre parenthèses est une faute de frappe, pas un exemple de balise.
    const found = [...line.matchAll(/\((`[^)]+`)\)/g)].flatMap(([, group]) => codes(group))
    assert.equal(new Set(found.map((code) => auditRules[code]?.category)).size, 1, line)
    return found
  })
  assert.deepEqual(cited.sort(), Object.keys(auditRules).sort())
})

test('Les documents annoncent le bon nombre de contrôles', () => {
  const count = Object.keys(auditRules).length
  assert.ok(read('docs/audit.md').includes(`Sillage applique ${count} contrôles`))
  for (const path of ['README.md', 'docs/mcp.md', 'docs/native.md']) {
    const found = [...read(path).matchAll(/(\d+) contrôles/g)].map(([, n]) => Number(n))
    assert.deepEqual([...new Set(found)], [count], path)
  }
})

test('docs/mcp.md annonce le bon nombre de crawls d’agents gardés', () => {
  const kept = [...section(read('docs/mcp.md'), 'Retrouver ses crawls').matchAll(/(\d+) derniers/g)]
  assert.deepEqual(
    kept.map(([, n]) => Number(n)),
    [agentVisits, agentVisits],
  )
})

test('docs/audit.md donne les seuils du code', () => {
  const table = section(read('docs/audit.md'), 'Repères chiffrés')
  const { title, description, words, url, parameters, responseMs, largeBytes, resourceBytes } =
    thresholds
  for (const line of [
    `| Titre | ${title[0] + 1} à ${title[1]} caractères |`,
    `| Méta-description | ${description[0]} à ${description[1]} caractères |`,
    `| Page courte | Moins de ${words} mots |`,
    `| Adresse | Plus de ${url} caractères ou de ${parameters} paramètres |`,
    `| Réponse du serveur | Plus de ${String(responseMs / 1000).replace('.', ',')} s |`,
    `| Document HTML | ${largeBytes / 1024 / 1024} Mio ou plus |`,
    `| Image, CSS ou JavaScript | Plus de ${resourceBytes / 1024} Kio |`,
  ])
    assert.ok(table.includes(line), line)
})

test('docs/mcp.md décrit tous les outils du mode installé', async (t) => {
  const client = await memory(t, await createMcpServer(['--workspace', '--project', directory(t)]))
  const rows = section(read('docs/mcp.md'), 'Outils').match(/^\| `\w+`/gm) ?? []
  assert.deepEqual(
    rows.flatMap(codes).sort(),
    (await client.listTools()).tools.map((tool) => tool.name).sort(),
  )
})

test('docs/crawl.md décrit chaque réglage d’un agent et du terminal', async (t) => {
  const page = read('docs/crawl.md')
  const rows = page.split('\n').flatMap((line) => (line.startsWith('| [') ? [line.split(' | ')] : []))
  const client = await memory(t, await createMcpServer(['--workspace', '--project', directory(t)]))
  const crawl = (await client.listTools()).tools.find((tool) => tool.name === 'crawl_site')!
  assert.deepEqual(
    [...rows.flatMap(([, , agent]) => codes(agent)), 'limit', 'url'].sort(),
    Object.keys(crawl.inputSchema.properties!).sort(),
  )
  // --checkpoint range la progression. Il ne change rien à ce que la visite lit.
  const usage = read('src/cli.ts').split('\n  crawl <URL>')[1].split('\n  insights')[0]
  const flags = (text: string) => text.match(/--[a-z]+/g) ?? []
  assert.deepEqual(
    [...rows.flatMap(([, , , terminal]) => flags(terminal)), '--checkpoint'].sort(),
    flags(usage).sort(),
  )
  const plain = page.replace(/\s/g, ' ')
  for (const phrase of [
    `La liste en accepte ${maxList.toLocaleString('fr-FR').replace(/\s/g, ' ')}.`,
    `Le plafond est de ${maxResources} liens par crawl.`,
  ])
    assert.ok(plain.includes(phrase), phrase)
})
