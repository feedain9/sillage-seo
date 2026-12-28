import assert from 'node:assert/strict'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { crawlWithTransport } from '../src/crawler.ts'
import { decodeXml } from '../src/decode.ts'

const start = 'https://boutique.test/'
const xml = start + 'sitemap.xml'
const archive = xml + '.gz'
const limit = 2 * 1024 * 1024
const document = '<urlset><url><loc>https://boutique.test/été</loc></url></urlset>'
const gzip = { 'content-encoding': 'gzip' }

test('décode un seul niveau de gzip, par suffixe, type MIME ou encodage HTTP', () => {
  const bytes = gzipSync(document)
  assert.equal(decodeXml(xml, {}, Buffer.from(document)), document)
  assert.equal(decodeXml(archive + '?v=1', {}, bytes), document)
  assert.equal(decodeXml(xml, { 'Content-Type': 'application/gzip' }, bytes), document)
  assert.equal(decodeXml(xml, { 'Content-Encoding': 'GZip' }, bytes), document)
  assert.equal(decodeXml(archive, gzip, bytes), document)
  assert.throws(() => decodeXml(archive, gzip, gzipSync(bytes)), /imbriquée/)
  assert.throws(() => decodeXml(xml, gzip, bytes.subarray(0, -1)), /gzip invalide/)
  assert.throws(() => decodeXml(archive, {}, Buffer.from(document)), /gzip invalide/)
})

test('applique le seuil de 2 Mio à la réception et à la sortie cumulée de zlib', () => {
  const full = Buffer.alloc(limit, 32)
  assert.equal(decodeXml(xml, {}, full).length, limit)
  assert.equal(decodeXml(archive, {}, gzipSync(full)).length, limit)
  const wire = gzipSync(full, { level: 0 })
  assert.ok(wire.byteLength > limit)
  assert.throws(() => decodeXml(archive, {}, wire), /Document de plus de 2 Mio/)
  assert.throws(() => decodeXml(xml, {}, 'é'.repeat(limit / 2 + 1)), /2 Mio/)
  const large = gzipSync(Buffer.alloc(limit + 1, 32))
  assert.throws(() => decodeXml(archive, {}, large), /décompressé de plus de 2 Mio/)
  const multiple = Buffer.concat([gzipSync(full), gzipSync('\n')])
  assert.throws(() => decodeXml(archive, {}, multiple), /décompressé de plus de 2 Mio/)
})

test('rejette les octets UTF-8 invalides et les encodages inconnus ou combinés', () => {
  const invalid = Uint8Array.of(0xc3, 0x28)
  assert.throws(() => decodeXml(xml, {}, invalid), /UTF-8/)
  assert.throws(() => decodeXml(archive, {}, gzipSync(invalid)), /UTF-8/)
  assert.throws(() => decodeXml(xml, { 'content-type': 'text/xml; charset=latin1' }, document), /UTF-8/)
  for (const value of ['br', 'deflate', 'gzip, gzip', 'identity, gzip', 'gzip, br']) {
    assert.throws(
      () => decodeXml(archive, { 'content-encoding': value }, gzipSync(document)),
      /Encodage/,
    )
  }
})

test('réserve gzip aux pages et sitemaps, et borne aussi les scripts et les règles robots', async () => {
  const unsupported = [
    ['', { status: 200, headers: gzip, body: gzipSync('accepté') }],
    ['fetch', { status: 200, headers: { 'content-encoding': 'br' }, body: Buffer.from('interdit') }],
    ['size', { status: 200, body: Buffer.alloc(limit + 1) }],
  ] as const
  for (const [reason, response] of unsupported) {
    const robots = await crawlWithTransport(start, async () => response)
    assert.deepEqual(robots.reasons, ['robots-unavailable'])
    const page = await crawlWithTransport(start, async (url) =>
      url === start ? response : { status: 404 },
    )
    assert.deepEqual(page.reasons, reason ? [reason] : [])
    let received = ''
    let requested = ''
    const rendered = await crawlWithTransport(
      start,
      async (url) => {
        if (url === start + 'robots.txt') return { status: 404 }
        if (url === start) return { status: 200, body: Buffer.from('<title>Avant</title>') }
        requested = url
        return response
      },
      {
        render: async (_, html, __, read) => {
          received = html
          await read(start + 'script.js')
          return html
        },
      },
    )
    assert.equal(received, '<title>Avant</title>')
    assert.equal(requested, start + 'script.js')
    assert.deepEqual(rendered.reasons, ['render'])
  }
})

test('préserve le jeu de caractères HTML et contrôle la taille du texte converti', async () => {
  const headers = { 'content-type': 'text/html; charset=windows-1252' }
  const page = async (body: Buffer) =>
    crawlWithTransport(start, async (url) =>
      url === start ? { status: 200, headers, body } : { status: 404 },
    )
  assert.equal((await page(Buffer.from('<title>Été</title>', 'latin1'))).pages[0].title, 'Été')
  assert.deepEqual((await page(Buffer.alloc(limit, 0xe9))).reasons, ['size'])
})

test('lit un morceau de page ou un script dans le jeu de caractères de sa réponse', async () => {
  const text = '<h1>Été</h1>'
  for (const [type, body] of [
    ['text/html; charset=ISO-8859-1', Buffer.from(text, 'latin1')],
    ['text/html', Buffer.from(text)],
    // Un navigateur ignore un nom inconnu.
    ['text/javascript; charset=inconnu', Buffer.from(text)],
  ] as const) {
    let received = ''
    const data = await crawlWithTransport(
      start,
      async (url) => {
        if (url === start) return { status: 200 }
        return url === start + 'morceau'
          ? { status: 200, headers: { 'content-type': type }, body }
          : { status: 404 }
      },
      {
        render: async (_, html, __, read) => {
          received = (await read(start + 'morceau')).body
          return html
        },
      },
    )
    assert.deepEqual([received, data.reasons], [text, []], type)
  }
})
