import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

export function CopyAction({ text, label }: { text: string; label: string }) {
  const [last, setLast] = useState<{ text: string; ok: boolean }>()
  const done = last?.text === text && last.ok
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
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
