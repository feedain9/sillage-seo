import { crawlWithTransport, type Transport } from './crawler.ts'
import { demoSeed, demoVisits } from './demo-visits.ts'

export { demoSeed }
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

// En-têtes que le serveur de la boutique ajoute à chaque page HTML.
const headers = {
  'content-type': 'text/html; charset=utf-8',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
}

const image = (size: number) => ({
  status: 200,
  headers: {
    'content-type': 'image/jpeg',
    'content-length': String(size),
    'cache-control': 'public, max-age=2592000',
  },
})
// La photo du banc manque, celle de l’atelier est trop lourde et le script n’est ni compressé ni mis en cache.
const files: Record<string, { status: number; headers?: Record<string, string> }> = {
  '/orme.css': {
    status: 200,
    headers: {
      'content-type': 'text/css',
      'content-encoding': 'gzip',
      'content-length': '18432',
      'cache-control': 'public, max-age=31536000, immutable',
    },
  },
  '/boutique.js': {
    status: 200,
    headers: { 'content-type': 'text/javascript', 'content-length': '245760' },
  },
  '/banc.jpg': { status: 404, headers: { 'content-type': 'text/html' } },
  '/photos/atelier.jpg': image(1_887_436),
  '/table.jpg': { status: 301, headers: { location: '/photos/table-saule.jpg' } },
  '/photos/table-saule.jpg': image(143_360),
}
const photos: Record<string, string> = {
  '/': '<img src="/photos/atelier.jpg" alt="Établi de l’atelier" width="1600" height="900">',
  '/banc-aube': '<img src="/banc.jpg" width="600" height="400">',
  '/table-saule': '<img src="/table.jpg" alt="Table Saule" width="1200" height="800">',
}

// Ces pages en citent d’autres sans les lier.
const mentions: Record<string, string> = {
  '/collection': '<p>Le banc Aube et la table Saule se marient avec tous nos meubles.</p>',
  '/contact': '<p>Demande ton nuancier sur mesure, il part par courrier.</p>',
  '/entretien': '<p>Une couche d’huile par an suffit au banc Aube.</p>',
  '/le-bois': '<p>Le chêne du banc Aube vient de la même forêt que celui de la table Saule.</p>',
}

// A deterministic website served in memory, using the same queue and HTML parser.
export const fixture: Transport = async (url) => {
  const path = new URL(url).pathname
  if (path === '/robots.txt')
    return {
      status: 200,
      body: [
        'User-agent: *',
        'Disallow: /prive',
        '',
        'User-agent: OAI-SearchBot',
        'Disallow: /prive',
        'Disallow: /atelier',
        '',
        'User-agent: Claude-SearchBot',
        'Disallow: /prive',
        'Disallow: /journal',
        '',
        'User-agent: GPTBot',
        'User-agent: ClaudeBot',
        'Disallow: /',
        '',
        'Sitemap: ' + demoSeed + 'sitemap.xml',
      ].join('\n'),
    }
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
  if (path in files) return files[path]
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
  const editorial: Record<string, string> = {
    '/': '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Maison Orme"}</script>',
    '/journal': `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Blog"},{"@type":"WebPage"}]}</script>
      <h2>Comment choisissons-nous le bois ?</h2>
      <p>Pour chaque livraison, notre équipe compare la provenance des planches avec les fiches du fournisseur. Elle consulte aussi le <a href="https://bois.test/registre">registre des essences</a> avant de retenir un lot.</p>`,
    '/le-bois': '<script type="application/ld+json">{"@type":"Article",}</script>',
  }
  const summary = `Maison Orme · ${name || 'Nuancier'}. Mobilier et objets en bois massif, dessinés et fabriqués dans notre atelier.`
  return {
    status: 200,
    headers,
    body: `<!doctype html><html lang="fr"><head><title>${name}</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="${name || 'Nuancier'}">
      <meta property="og:type" content="website"><meta property="og:url" content="${new URL(path, demoSeed).href}">
      <meta name="twitter:card" content="summary">
      ${path === '/journal' ? '' : '<meta property="og:image" content="https://maison-orme.test/visuel.jpg">'}
      ${path === '/tables' ? '<link rel="alternate" hreflang="fr" href="https://maison-orme.test/tables"><link rel="alternate" hreflang="fr-CA" href="https://maison-orme.test/collection">' : ''}
      ${['/contact', '/assises', '/banc-aube'].includes(path) ? '' : '<meta name="description" content="' + summary + '">'}
      <link rel="canonical" href="${path}">
      <link rel="stylesheet" href="/orme.css"><script src="/boutique.js" defer></script>
      ${['/recherche', '/mentions'].includes(path) ? '<meta name="robots" content="noindex">' : ''}
      </head><body>
      ${photos[path] ?? ''}
      ${content}${editorial[path] ?? ''}${mentions[path] ?? ''}${links}`,
  }
}
export const previousFixture: Transport = async (url, signal) => {
  const path = new URL(url).pathname
  if (path === '/lampe-iris') {
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<title>Lampe Iris</title><h1>Lampe Iris</h1><a href="/">Accueil</a>',
    }
  }
  if (path === '/entretien') return { status: 404, body: '<title>Page introuvable</title>' }
  if (path === '/banc.jpg') return image(98_304)
  const reply = await fixture(url, signal)
  if (path === '/nuancier' && reply.body)
    reply.body = reply.body.replace('<title></title>', '<title>Nuancier</title>')
  if (path === '/mentions' && reply.body)
    reply.body = reply.body.replace('content="noindex"', 'content="index"')
  return reply
}
async function sample(site: Transport, created: string) {
  return {
    ...(await crawlWithTransport(demoSeed, site, {
      limit: 40,
      sitemap: demoSeed + 'sitemap.xml',
      resources: true,
    })),
    started: created,
    created,
  }
}
const [after, before] = demoVisits
export const demo = () => sample(fixture, after.created)
export const demoBefore = () => sample(previousFixture, before.created)
