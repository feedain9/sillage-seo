import type { Job } from './checkpoint.ts'
import type { Page } from './types.ts'

export type FrontierRequest = (request: unknown) => Promise<unknown>
type Initial = {
  seed: string
  limit: number
  queue: Job[]
  done: number
  spent: number
  sitemap: boolean
}

function invalid(): never {
  throw new Error('File de crawl invalide ou désynchronisée.')
}

// The worker keeps a mirror of the committed queue to validate every response.
// The native engine can select existing candidates, never supply new URLs.
export async function nativeFrontier(
  send: FrontierRequest,
  initial: Initial,
  known: Set<string>,
  trusted: (url: string) => boolean,
) {
  const { queue, limit } = initial
  let cursor = initial.done
  function verifyNext(reply: unknown) {
    if (!reply || typeof reply !== 'object' || !('next' in reply)) invalid()
    const expected = queue[cursor]
    const next = reply.next
    if (!expected) {
      if (next !== null) invalid()
      return null
    }
    if (
      !next ||
      typeof next !== 'object' ||
      !('url' in next) ||
      next.url !== expected.url ||
      !('depth' in next) ||
      next.depth !== expected.depth
    )
      invalid()
    return expected
  }
  let next = verifyNext(await send({ op: 'init', ...initial }))

  function accept(reply: unknown, urls: string[], depth: number, expectedKeep: number) {
    if (
      !reply ||
      typeof reply !== 'object' ||
      !('added' in reply) ||
      !Array.isArray(reply.added) ||
      !('limited' in reply) ||
      typeof reply.limited !== 'boolean' ||
      !('keep' in reply) ||
      reply.keep !== expectedKeep ||
      reply.added.length > limit - queue.length
    )
      invalid()
    const jobs: Job[] = []
    let previous = -1
    for (const index of reply.added) {
      if (!Number.isInteger(index) || index <= previous || index >= urls.length) invalid()
      const url = urls[index]
      if (known.has(url) || !trusted(url)) invalid()
      previous = index
      known.add(url)
      jobs.push({ url, depth })
    }
    queue.push(...jobs)
    if (reply.limited && queue.length !== limit) invalid()
    next = verifyNext(reply)
    return { jobs, limited: reply.limited, keep: reply.keep }
  }

  return {
    get next() {
      return next
    },
    async page({ url, depth, links, redirect }: Page, remaining: number) {
      const reply = await send({ op: 'page', url, links, redirect })
      cursor++
      const keep = Math.min(links.length, remaining)
      const candidates = redirect ? [redirect] : keep === links.length ? links : links.slice(0, keep)
      return accept(reply, candidates, depth + 1, keep)
    },
    async sitemap(urls: string[]) {
      return accept(await send({ op: 'sitemap', urls }), urls, 0, 0)
    },
  }
}
