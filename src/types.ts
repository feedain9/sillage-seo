export type Page = {
  url: string
  status: number | null
  depth: number
  title: string
  description: string
  h1: string[]
  canonical: string
  noindex: boolean
  contentType: string
  redirect: string
  error: string
  links: string[]
  linksTruncated?: boolean
  contentHash?: string
  wordCount?: number
  geo?: import('./geo.ts').GeoPage
}

export type Crawl = {
  seed: string
  pages: Page[]
  truncated: boolean
  created?: string
  limit?: number
  rulesVersion?: string
  reasons?: string[]
  javascript?: boolean
  sitemap?: { url: string; urls: string[]; files: number; skipped: number; errors: string[] }
}
