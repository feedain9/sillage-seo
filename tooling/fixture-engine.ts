// Test-only transport compiled in a temporary directory instead of the release worker.
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
const site: Transport = async (raw) => {
  const { hostname, pathname } = new URL(raw)
  if (pathname === '/robots.txt') return { status: 200, body: 'User-agent: *\nDisallow: /deny' }
  if (hostname === 'volume.test') {
    const n = Number(pathname.slice(1)) || 0
    return {
      status: 200,
      body:
        '<title>Page ' +
        n +
        '</title><h1>Page ' +
        n +
        '</h1>' +
        (n < 9999 ? '<a href="/' + (n + 1) + '">Suivant</a>' : ''),
    }
  }
  // scan-smoke.mjs a archivé un audit où /second répondait encore.
  if (hostname === 'casse.test')
    return pathname === '/'
      ? { status: 200, body: '<title>Accueil</title><a href="/second">Suite</a>' }
      : { status: 404 }
  if (hostname !== 'hydratation.test') throw new Error('Domaine hors test.')
  if (pathname === '/sitemap.xml')
    return {
      status: 200,
      body: '<urlset><url><loc>https://hydratation.test/catalogue</loc></url></urlset>',
    }
  if (pathname === '/hydrate.js')
    return {
      status: 200,
      headers: { 'content-type': 'application/javascript' },
      body: 'fetch("/data").then(r=>r.json()).then(data=>{document.title=data.name;document.body.insertAdjacentHTML("beforeend",\'<a href="/suite">Suivant</a>\')})',
    }
  if (pathname === '/data')
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"name":"Titre hydraté"}',
    }
  if (pathname === '/')
    return {
      status: 200,
      body: '<title>Titre initial</title><body><script src="/hydrate.js"></script></body>',
    }
  return { status: 200, body: '<title>' + pathname.slice(1) + '</title><h1>Texte complet</h1>' }
}

export const crawl = (seed: string, options: CrawlOptions) => crawlWithTransport(seed, site, options)
