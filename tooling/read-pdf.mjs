// Relit un PDF avec PDFKit, comme Aperçu. macOS le fournit, il n’y a rien à installer.
import { execFileSync } from 'node:child_process'

const script = `
ObjC.import('Quartz')
function run([path]) {
  const pdf = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(path))
  const texts = Array.from({ length: Number(pdf.pageCount) }, (_, i) => pdf.pageAtIndex(i).string.js)
  return JSON.stringify({ about: ObjC.deepUnwrap(pdf.documentAttributes), texts })
}`

/** Ce que le document dit de lui-même, puis le texte de chaque page sans ses espaces. */
export function readPdf(path) {
  const args = ['-l', 'JavaScript', '-e', script, path]
  const { about, texts } = JSON.parse(execFileSync('/usr/bin/osascript', args, { encoding: 'utf8' }))
  return { about, pages: texts.map((text) => text.replace(/\s/g, '')) }
}
