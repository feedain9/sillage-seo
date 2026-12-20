import { crawlWithTransport, type Transport } from './crawler.ts'

export const demoSeed = 'https://maison-orme.test/'
const catalog: Record<string, string> = {
  '/': 'Maison Orme — Mobilier et objets',
  '/collection': 'La collection',
  '/journal': 'Le journal',
  '/atelier': 'Notre atelier',
  '/contact': 'Contact',
  '/livraison': 'Livraison et retours',
  '/luminaires': 'Lampes et appliques',
  '/tables': 'Tables en bois',
  '/assises': 'Chaises et fauteuils',
  '/banc-aube': 'Banc Aube',
  '/table-saule': 'Table Saule',
  '/le-bois': 'Le bois dans nos ateliers',
  '/entretien': 'Entretenir le bois',
  '/recherche': 'Recherche',
  '/mentions': 'Mentions légales',
  '/nuancier': '',
  '/boutique': 'Ancienne boutique',
  '/lampe-iris': 'Lampe Iris',
  '/catalogue.pdf': 'Catalogue',
  '/prive': 'Espace privé',
  '/ancienne-collection': 'Ancienne collection',
  '/soldes': 'Soldes',
  '/promotions': 'Promotions',
  '/livraison-impression': 'Imprimer les conditions de livraison',
}
const routes: Record<string, string[]> = {
  '/': [
    '/collection',
    '/journal',
    '/atelier',
    '/contact',
    '/boutique',
    '/livraison',
    '/recherche',
    '/mentions',
  ],
  '/collection': ['/luminaires', '/tables', '/assises', '/lampe-iris', '/nuancier'],
  '/journal': ['/le-bois', '/entretien'],
  '/atelier': ['/catalogue.pdf', '/prive'],
  '/contact': ['/catalogue.pdf', '/ancienne-collection', '/soldes'],
  '/assises': ['/banc-aube'],
  '/tables': ['/table-saule'],
  '/luminaires': ['/lampe-iris'],
  '/table-saule': ['/entretien'],
}

// A deterministic website served in memory, using the same queue and HTML parser.
const fixture: Transport = async (url) => {
  const path = new URL(url).pathname
  if (path === '/robots.txt') return { status: 200, body: 'User-agent: *\nDisallow: /prive' }
  if (path === '/sitemap.xml') {
    const urls = Object.keys(catalog).filter(
      (p) =>
        ![
          '/prive',
          '/boutique',
          '/recherche',
          '/mentions',
          '/soldes',
          '/promotions',
          '/ancienne-collection',
          '/catalogue.pdf',
          '/nuancier',
        ].includes(p),
    )
    return {
      status: 200,
      body:
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        urls.map((p) => '<url><loc>' + new URL(p, demoSeed).href + '</loc></url>').join('') +
        '</urlset>',
    }
  }
  if (path === '/ancienne-collection') return { status: 302, headers: { location: '/boutique' } }
  if (path === '/soldes') return { status: 301, headers: { location: '/promotions' } }
  if (path === '/promotions') return { status: 302, headers: { location: '/soldes' } }
  if (path === '/boutique') return { status: 301, headers: { location: '/collection' } }
  if (['/catalogue.pdf', '/lampe-iris'].includes(path) || !(path in catalog)) {
    return {
      status: 404,
      headers: { 'content-type': 'text/html' },
      body: '<title>Page introuvable</title>',
    }
  }
  const name = catalog[path]
  const delivery = path === '/livraison' || path === '/livraison-impression'
  const content = delivery
    ? '<h1>Livraison et retours</h1><p>Nos meubles sont livrés à domicile sur rendez-vous. Nous reprenons les emballages et installons chaque meuble dans la pièce de votre choix.</p>'
    : path === '/atelier'
      ? ''
      : '<h1>' + (name || 'Nuancier') + '</h1>'
  const links = [...(routes[path] || []), '/']
    .map((p) => '<a href="' + p + '">' + catalog[p] + '</a>')
    .join('')
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: `<!doctype html><title>${name}</title>
      ${['/contact', '/assises', '/banc-aube'].includes(path) ? '' : '<meta name="description" content="Maison Orme · ' + (name || 'Nuancier') + '">'}
      <link rel="canonical" href="${path}">
      ${['/recherche', '/mentions'].includes(path) ? '<meta name="robots" content="noindex">' : ''}
      ${content}${links}`,
  }
}
const previousFixture: Transport = async (url, signal) => {
  const path = new URL(url).pathname
  if (path === '/lampe-iris') {
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<title>Lampe Iris</title><h1>Lampe Iris</h1><a href="/">Accueil</a>',
    }
  }
  if (path === '/entretien') return { status: 404, body: '<title>Page introuvable</title>' }
  const reply = await fixture(url, signal)
  if (path === '/nuancier' && reply.body)
    reply.body = reply.body.replace('<title></title>', '<title>Nuancier</title>')
  if (path === '/mentions' && reply.body)
    reply.body = reply.body.replace('content="noindex"', 'content="index"')
  return reply
}
async function sample(site: Transport, created: string) {
  return {
    ...(await crawlWithTransport(demoSeed, site, { limit: 40, sitemap: demoSeed + 'sitemap.xml' })),
    created,
  }
}
export const demo = () => sample(fixture, '2026-12-18T10:00:00.000Z')
export const demoBefore = () => sample(previousFixture, '2026-12-11T10:00:00.000Z')
