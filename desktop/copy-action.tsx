import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

/** Un long texte peut n’être écrit qu’au moment de le copier. */
type Text = string | (() => string)

export function CopyAction({ text, label }: { text: Text; label: string }) {
  const [last, setLast] = useState<{ text: Text; ok: boolean }>()
  const done = last?.text === text && last.ok
  async function copy() {
    try {
      await navigator.clipboard.writeText(typeof text === 'string' ? text : text())
      setLast({ text, ok: true })
    } catch {
      setLast({ text, ok: false })
    }
  }
  return (
    <button className="plainAction" disabled={!text} onClick={copy} aria-live="polite">
      {done ? <Check size={14} /> : <Copy size={14} />}
      {done ? 'Copié' : last?.text === text ? 'Sélectionne le texte puis ⌘C' : label}
    </button>
  )
}
