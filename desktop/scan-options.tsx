import { useLayoutEffect, useRef, useState } from 'react'
import { Check, CodeXml, FileCode2, Images, Server, X } from 'lucide-react'
import { maxResources } from '../src/technical-collect.ts'
import { typedUrl } from '../src/urls.ts'
import type { ScanConfig } from './bridge.ts'

export function ScanOptions({
  config,
  save,
  close,
}: {
  config: ScanConfig
  save: (config: ScanConfig) => void
  close: () => void
}) {
  const [javascript, setJavascript] = useState(config.javascript)
  const [sitemap, setSitemap] = useState(config.sitemap ?? '')
  const [resources, setResources] = useState(!!config.resources)
  const [server, setServer] = useState(config.server ?? '')
  const dialog = useRef<HTMLDialogElement>(null)
  // Fermée tant qu’elle est encore dans la page, la boîte rend le clavier au bouton qui l’a ouverte.
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog aria-labelledby="opts-title" ref={dialog} onCancel={close} className="scanOptions">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save({
            javascript,
            sitemap: sitemap.trim() || undefined,
            resources,
            server: typedUrl(server) || undefined,
          })
        }}
      >
        <div>
          <h2 id="opts-title">Options du crawl</h2>
          <button type="button" aria-label="Fermer les options" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <label htmlFor="served">
          <Server size={17} />
          Serveur à explorer <small>Facultatif</small>
        </label>
        <input
          id="served"
          type="text"
          spellCheck={false}
          placeholder="http://localhost:3000"
          maxLength={4096}
          value={server}
          onChange={(e) => setServer(e.target.value)}
        />
        <p>
          Serveur local ou préproduction, lu à la place du site en ligne. Les pages gardent l’adresse du
          site. Tu peux donc comparer les deux versions.
        </p>
        <label htmlFor="xml">
          <FileCode2 size={17} />
          Sitemap XML <small>Facultatif</small>
        </label>
        <input
          id="xml"
          type="text"
          spellCheck={false}
          placeholder="/sitemap.xml"
          maxLength={4096}
          value={sitemap}
          onChange={(e) => setSitemap(e.target.value)}
        />
        <p>
          Indique un chemin ou une adresse du même site. Sillage explore d’abord les liens, puis les URL
          supplémentaires du sitemap dans la limite choisie.
        </p>
        <label htmlFor="files">
          <Images size={17} />
          Images, CSS et JavaScript
          <input
            id="files"
            type="checkbox"
            checked={resources}
            onChange={(e) => setResources(e.target.checked)}
          />
        </label>
        <p>
          Sillage demande aussi les fichiers du même site utilisés par les pages, {maxResources} au
          plus. L’audit signale ceux qui manquent, pèsent trop lourd ou se chargent mal. La visite dure
          plus longtemps.
        </p>
        {window.sillage.native ? (
          <p>
            Cette bêta analyse le HTML initial. Le rendu JavaScript reste disponible dans Sillage
            classique.
          </p>
        ) : (
          <>
            <label htmlFor="js">
              <CodeXml size={17} />
              Rendu JavaScript
              <input
                id="js"
                type="checkbox"
                checked={javascript}
                onChange={(e) => setJavascript(e.target.checked)}
              />
            </label>
            <p>
              Chromium exécute les scripts dans une session isolée. Les scripts et données du même site
              peuvent entraîner des requêtes supplémentaires. Les ressources tierces sont bloquées.
            </p>
          </>
        )}
        <div>
          <button type="button" className="export" onClick={close}>
            Annuler
          </button>
          <button className="primary">
            <Check size={16} />
            Appliquer
          </button>
        </div>
      </form>
    </dialog>
  )
}
