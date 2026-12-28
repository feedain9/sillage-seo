// Google simulé, chargé avec -r avant une fenêtre d’essai. Aucune de ces demandes ne quitte le Mac.
// Il connaît seulement le site fictif de .claude/skills/verify et note ses demandes dans google.log.
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

const host = 'www.atelier.example'
const paths = ['/', '/guide', '/catalogue', '/p1', '/inconnue']
const properties = [`https://${host}/`, 'sc-domain:atelier.example', '123456789']
const refuse = (code) => Response.json({ error: { code, message: 'Refus simulé' } }, { status: code })
const rows = (row) => Response.json({ rows: paths.map(row) })

const services = {
  'oauth2.googleapis.com': (url, { body }) => ({
    label: 'OAuth',
    answer: () =>
      new URLSearchParams(body).get('assertion')?.split('.').length === 3
        ? Response.json({ access_token: 'jeton-fictif-du-compte', token_type: 'Bearer' })
        : refuse(400),
  }),
  'www.googleapis.com': (url) => {
    const property = decodeURIComponent(url.pathname.split('/')[4])
    const row = (path, i) => ({
      keys: [`https://${host}${path}`],
      clicks: 40 - 10 * i,
      impressions: 900 - 100 * i,
      position: 3.4 + i,
    })
    return { label: 'Search Console · ' + property, property, answer: () => rows(row) }
  },
  'analyticsdata.googleapis.com': (url) => {
    const property = /properties\/(\d+):runReport$/.exec(url.pathname)?.[1]
    const row = (path, i) => ({
      dimensionValues: [{ value: host + path }],
      metricValues: [{ value: String(75 - 10 * i) }],
    })
    return { label: 'GA4 · ' + property, property, answer: () => rows(row) }
  },
  'pagespeedonline.googleapis.com': (url) => {
    const page = url.searchParams.get('url')
    const device = url.searchParams.get('strategy')
    const metric = (numericValue) => ({ numericValue })
    const lighthouseResult = {
      finalUrl: page,
      fetchTime: '2026-12-01T09:00:00.000Z',
      categories: { performance: { score: device === 'mobile' ? 0.62 : 0.91 } },
      audits: {
        'largest-contentful-paint': metric(2400),
        'cumulative-layout-shift': metric(0.02),
        'total-blocking-time': metric(130),
      },
    }
    const answer = () => Response.json({ lighthouseResult })
    return { label: `PageSpeed · ${device} · ${page}`, answer, slow: true }
  },
}

const real = globalThis.fetch
globalThis.fetch = async (target, init = {}) => {
  const url = new URL(target)
  // Le reste vise ce Mac, comme Ollama.
  if (!url.hostname.endsWith('.googleapis.com')) return real(target, init)
  const { label, property, answer, slow } = services[url.hostname](url, init)
  appendFileSync(join(process.env.TMPDIR, 'google.log'), label + '\n')
  // Le vrai PageSpeed répond en dizaines de secondes. Un arrêt coupe l’attente.
  await sleep(slow ? 1000 : 100, undefined, { signal: init.signal })
  const headers = new Headers(init.headers)
  if (property) {
    const token = headers.get('authorization') ?? ''
    if (!token.startsWith('Bearer jeton-fictif') || token.endsWith('expire')) return refuse(401)
    if (!properties.includes(property)) return refuse(403)
  }
  return headers.get('x-goog-api-key')?.includes('QUOTA') ? refuse(429) : answer()
}
