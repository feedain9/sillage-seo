import { Component, memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Link2, X } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

type CopyProps = { value: string; label: string; children?: ReactNode }

export function CopyText({ value, label, children }: CopyProps) {
  const [status, setStatus] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('Copié')
    } catch {
      setStatus('Copie impossible')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setStatus(''), 1800)
  }
  const Icon = status ? (status === 'Copié' ? Check : X) : children ? Link2 : Copy
  return (
    <button
      type="button"
      className={children ? 'mdLink' : 'mdCopy'}
      aria-label={status || label}
      title={status || label}
      onClick={copy}
    >
      {children}
      <Icon aria-hidden size={children ? 12 : 14} />
    </button>
  )
}

// Model output never supplies browser navigation, resources or executable HTML.
const components: Components = {
  img: ({ alt }) => <>{alt}</>,
  a({ href, children }) {
    const url = href && /^https?:\/\//i.test(href) ? URL.parse(href) : null
    if (!url || url.username || url.password) return <>{children}</>
    return (
      <CopyText value={url.href} label={'Copier le lien vers ' + url.href}>
        {children}
      </CopyText>
    )
  },
  pre({ node, children }) {
    const code = node?.children[0]
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>
    const text = code.children[0]
    const names = code.properties.className
    const language = Array.isArray(names) && String(names[0]).replace(/^language-/, '')
    return (
      <div className="mdBlock">
        <div className="mdTools">
          <span>{language || 'Code'}</span>
          {text?.type === 'text' && <CopyText value={text.value} label="Copier le code" />}
        </div>
        <pre>{children}</pre>
      </div>
    )
  },
  table: ({ children }) => (
    <div className="mdTable">
      <table>{children}</table>
    </div>
  ),
  th: ({ children, style }) => <th data-align={style?.textAlign}>{children}</th>,
  td: ({ children, style }) => <td data-align={style?.textAlign}>{children}</td>,
}

class SafeAnswer extends Component<{ text: string }> {
  state = { plain: false }
  static getDerivedStateFromError() {
    return { plain: true }
  }
  render() {
    const { text } = this.props
    if (this.state.plain || text.length > 32768) return <p className="mdPlain">{text}</p>
    return (
      <Markdown components={components} remarkPlugins={[remarkGfm]}>
        {text}
      </Markdown>
    )
  }
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="chatMarkdown">
      <SafeAnswer text={text} />
    </div>
  )
})
