import { crawlWithTransport, type CrawlOptions } from '../src/crawler.ts'

export function crawl(seed: string, options: CrawlOptions) {
  return crawlWithTransport(
    seed,
    async (url) => {
      const path = new URL(url).pathname
      if (new URL(url).hostname === 'pause.test' && path === '/second')
        await new Promise((r) => setTimeout(r, 1500))
      if (path === '/robots.txt') return { status: 404 }
      if (path === '/missing') return { status: 404 }
      return {
        status: 200,
        body:
          '<title>Page</title><p>Même article</p>' +
          (path === '/' ? '<a href="/second"></a><a href="/missing"></a>' : ''),
      }
    },
    options,
  )
}
