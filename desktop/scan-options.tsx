import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, ChevronDown, X } from 'lucide-react'
import { entries, maxList, readScope, repeated } from '../src/scope.ts'
import { maxResources } from '../src/technical-collect.ts'
import { servedBy } from '../src/technical-server.ts'
import type { Scope } from '../src/types.ts'
import { typedUrl } from '../src/urls.ts'
import type { ScanConfig, Snapshot } from './bridge.ts'

type Texts = { [key in keyof Scope]?: string }
/** Réglages tels que la personne les écrit. Ils sont relus au lancement, avec l’adresse saisie. */
export type Choices = Omit<ScanConfig, 'scope' | 'login'> & { scope: Texts }
/** Accès à un site protégé. Il reste en mémoire et ne part que vers cette origine. */
export type Login = { origin: string; user: string; password: string }

/** Ce que la personne aurait écrit pour obtenir ces réglages. */
export function typed(scope: { [key in keyof Scope]?: readonly string[] } = {}): Texts {
  const { list, only, exclude, ignore } = scope
  const texts = { list, only, exclude, ignore: ignore && [ignore.join(', ')] }
  return Object.fromEntries(
    Object.entries(texts).flatMap(([key, lines]) => (lines ? [[key, lines.join('\n')]] : [])),
  )
}

/** Réglages à reprendre d’un audit. La démonstration n’en donne aucun. */
export function choicesOf({ id, data }: Snapshot): Choices {
  if (!id) return { javascript: false, scope: {} }
  const { seed, server, pages, sitemap, javascript, mobile, agent } = data
  return {
    javascript: !!javascript,
    mobile: !!mobile,
    sitemap: sitemap?.url,
    resources: pages.some((page) => page.resources),
    external: pages.some((page) => page.outbound),
    server: servedBy(seed, server?.origin) && server?.origin,
    // Un agent vérifie parfois trois pages. Son choix ne vaut pas pour la personne.
    scope: agent ? {} : typed(repeated(data)),
  }
}

/** Réglages propres à un site. Le rendu ou la version mobile valent pour tous. */
export const siteKeys = ['server', 'sitemap', 'list', 'only', 'exclude', 'ignore'] as const
export type SiteKey = (typeof siteKeys)[number]

export function without({ scope, ...config }: Choices, keys: readonly SiteKey[]): Choices {
  const left = <T extends object>(values: T) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key as SiteKey))) as T
  return { ...left(config), scope: left(scope) }
}

/** Parmi ces réglages, ceux que la personne n’a pas changés. */
export function untouched(before: Choices, after: Choices, keys: readonly SiteKey[]) {
  const [a, b] = [before, after].map(({ server, sitemap, scope }) => ({ server, sitemap, ...scope }))
  return keys.filter((key) => a[key] === b[key])
}

type Active = Omit<ScanConfig, 'scope' | 'login' | 'server'> & {
  scope?: { [key in keyof Scope]?: unknown }
}
/** Réglages actifs, en un mot, du plus déterminant au plus discret. */
export function badges({ scope = {}, ...config }: Active, login = false) {
  const active: [unknown, string][] = [
    [scope.list, 'Liste'],
    [scope.only || scope.exclude, 'Dossiers'],
    [config.mobile, 'Mobile'],
    [config.javascript, 'JS'],
    [config.sitemap, 'XML'],
    [config.resources, 'Fichiers'],
    [config.external, 'Liens'],
    [scope.ignore, 'Paramètres'],
    [login, 'Accès'],
  ]
  return active.flatMap(([on, label]) => (on ? label : []))
}

const reaches = {
  all: 'Tout le site',
  list: 'Une liste d’adresses',
  only: 'Certains dossiers',
} as const
type Reach = keyof typeof reaches
const missing = {
  list: 'Indique au moins une adresse à lire.',
  only: 'Indique au moins un dossier à lire.',
}
const web = (raw: string) => {
  const url = URL.parse(typedUrl(raw))
  return url && /^https?:$/.test(url.protocol) ? url.origin : undefined
}

function Field(props: { id: string; label: string; note?: string; hint: string; children: ReactNode }) {
  return (
    <div className="option">
      <label htmlFor={props.id}>{props.label}</label>
      {props.note && <small>{props.note}</small>}
      {props.children}
      <p id={props.id + '-hint'}>{props.hint}</p>
    </div>
  )
}

export function ScanOptions({
  choices,
  address,
  login: known,
  locked = false,
  planned = false,
  save,
  close,
}: {
  choices: Choices
  /** Adresse saisie, parfois encore vide. */
  address: string
  login?: Login
  /** Le site vient de demander un mot de passe. */
  locked?: boolean
  /** Visite planifiée. Elle porte sur un site en ligne, sans mot de passe. */
  planned?: boolean
  save: (choices: Choices, login: Login | undefined, address: string) => void
  close: () => void
}) {
  const [draft, setDraft] = useState(choices)
  const [reach, setReach] = useState<Reach>(
    choices.scope.list ? 'list' : choices.scope.only ? 'only' : 'all',
  )
  const [login, setLogin] = useState(known)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  // Fermée tant qu’elle est encore dans la page, la boîte rend le clavier au bouton qui l’a ouverte.
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    if (locked) node.querySelector<HTMLElement>('#user')?.focus()
    return () => node.close()
  }, [])
  const { scope, sitemap = '', server = '' } = draft
  const edit = (change: Partial<Choices>) => {
    setError('')
    setDraft({ ...draft, ...change })
  }
  const write = (change: Texts) => edit({ scope: { ...scope, ...change } })
  const urls = entries(scope.list ?? '')
  // Une liste d’URL complètes dit déjà quel site explorer.
  const site =
    address.trim() || (reach === 'list' && /^https?:/i.test(urls[0] ?? '') && web(urls[0])) || ''
  // Un mot de passe vaut pour un seul serveur. Avec une autre adresse, les deux champs se vident.
  const origin = web(server.trim() || site)
  const access = login?.origin === origin ? login : undefined
  const sign = (change: Partial<Login>) => {
    setError('')
    if (origin) setLogin({ user: '', password: '', ...access, ...change, origin })
  }

  function submit() {
    const { list, only, exclude, ignore } = scope
    const wanted = { all: { exclude, ignore }, list: { list, ignore }, only: { only, exclude, ignore } }
    const kept: Texts = Object.fromEntries(
      Object.entries(wanted[reach]).filter(([, text]) => text?.trim()),
    )
    const next = {
      ...draft,
      scope: kept,
      sitemap: sitemap.trim() || undefined,
      server: typedUrl(server) || undefined,
    }
    const blank = !access?.user && !access?.password
    try {
      if (reach !== 'all' && !kept[reach]) throw new Error(missing[reach])
      if (site) readScope(kept, site, next.server)
      if (access && !blank && (!access.password || !/^[^:]+$/.test(access.user)))
        throw new Error('Indique un identifiant, sans « : », et un mot de passe.')
    } catch (problem) {
      setError((problem as Error).message)
      return
    }
    save(next, access && blank ? undefined : login, site)
  }

  const text = (id: keyof Texts, rows: number, placeholder: string) => (
    <textarea
      id={id}
      rows={rows}
      spellCheck={false}
      wrap="off"
      aria-describedby={id + '-hint'}
      placeholder={placeholder}
      value={scope[id] ?? ''}
      onChange={(e) => write({ [id]: e.target.value })}
    />
  )
  const check = (
    id: 'javascript' | 'mobile' | 'resources' | 'external',
    label: string,
    hint: string,
  ) => (
    <div className="option">
      <label htmlFor={id}>
        {label}
        <input
          id={id}
          type="checkbox"
          aria-describedby={id + '-hint'}
          checked={!!draft[id]}
          onChange={(e) => edit({ [id]: e.target.checked })}
        />
      </label>
      <p id={id + '-hint'}>{hint}</p>
    </div>
  )
  return (
    <dialog aria-labelledby="opts-title" ref={dialog} onCancel={close} className="scanOptions">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className="optionHead">
          <h2 id="opts-title">Options du crawl</h2>
          <button type="button" aria-label="Fermer les options" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="optionGroups">
          <div>
            <div className="option">
              <label htmlFor="reach">Pages à lire</label>
              <span className="optionList">
                <select
                  id="reach"
                  value={reach}
                  onChange={(e) => {
                    setError('')
                    setReach(e.target.value as Reach)
                  }}
                >
                  {Object.entries(reaches).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </span>
            </div>
            {reach === 'list' && (
              <Field
                id="list"
                label="Adresses"
                note={urls.length ? urls.length.toLocaleString('fr-FR') : undefined}
                hint={`Une par ligne, ${maxList.toLocaleString('fr-FR')} au plus. Leurs liens ne sont pas suivis.`}
              >
                {text('list', 6, 'https://votre-site.fr/offre\n/contact')}
              </Field>
            )}
            {reach === 'only' && (
              <Field
                id="only"
                label="Dossiers à lire"
                hint="Un par ligne. La page de départ est toujours lue."
              >
                {text('only', 3, '/blog/\n/guides/')}
              </Field>
            )}
            {reach !== 'list' && (
              <Field
                id="exclude"
                label="Dossiers à exclure"
                hint="Un par ligne. L’étoile remplace n’importe quel texte."
              >
                {text('exclude', 2, '/panier/\n*/page/')}
              </Field>
            )}
            <Field
              id="ignore"
              label="Paramètres à ignorer"
              hint="Des adresses qui ne diffèrent que par eux comptent pour une seule page."
            >
              <input
                id="ignore"
                type="text"
                spellCheck={false}
                aria-describedby="ignore-hint"
                placeholder="utm_*, gclid"
                value={scope.ignore ?? ''}
                onChange={(e) => write({ ignore: e.target.value })}
              />
            </Field>
          </div>
          <div>
            <Field
              id="sitemap"
              label="Sitemap XML"
              hint={
                reach === 'list'
                  ? 'Un chemin ou une adresse du site. Ses pages ne s’ajoutent pas à la liste.'
                  : 'Un chemin ou une adresse du site. Ses pages sont lues après celles que les liens atteignent.'
              }
            >
              <input
                id="sitemap"
                type="text"
                spellCheck={false}
                aria-describedby="sitemap-hint"
                placeholder="/sitemap.xml"
                maxLength={4096}
                value={sitemap}
                onChange={(e) => edit({ sitemap: e.target.value })}
              />
            </Field>
            {check(
              'javascript',
              'Rendu JavaScript',
              `${window.sillage.native ? 'WebKit, le moteur de Safari,' : 'Chromium'} exécute les scripts du site, jamais ceux des autres. Le crawl dure plus longtemps.`,
            )}
            {check(
              'mobile',
              'Version mobile',
              'Sillage se présente comme un téléphone, avec un petit écran pour le rendu.',
            )}
            {check(
              'resources',
              'Images, CSS et JavaScript',
              `Signale les fichiers du site qui manquent, pèsent trop lourd ou se chargent mal. ${maxResources} au plus.`,
            )}
            {check(
              'external',
              'Liens vers d’autres sites',
              `Signale ceux qui sont cassés. Sillage demande alors une fois chaque adresse à son site, ${maxResources} au plus.`,
            )}
          </div>
          {!planned && (
            <div className="optionServer">
              <Field
                id="server"
                label="Serveur à explorer"
                note="Facultatif"
                hint="Serveur local ou préproduction, lu à la place du site en ligne. Les pages gardent l’adresse du site."
              >
                <input
                  id="server"
                  type="text"
                  spellCheck={false}
                  aria-describedby="server-hint"
                  placeholder="http://localhost:3000"
                  maxLength={4096}
                  value={server}
                  onChange={(e) => edit({ server: e.target.value })}
                />
              </Field>
              <div className="option optionLogin">
                <label htmlFor="user">Identifiant</label>
                <label htmlFor="password">Mot de passe</label>
                <input
                  id="user"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="login-hint"
                  disabled={!origin}
                  maxLength={400}
                  value={access?.user ?? ''}
                  onChange={(e) => sign({ user: e.target.value })}
                />
                <input
                  id="password"
                  type="password"
                  autoComplete="off"
                  aria-describedby="login-hint"
                  disabled={!origin}
                  maxLength={400}
                  value={access?.password ?? ''}
                  onChange={(e) => sign({ password: e.target.value })}
                />
                <p id="login-hint">
                  {origin
                    ? `Pour un site protégé. Envoyés seulement à ${origin}, jamais enregistrés.`
                    : 'Pour un site protégé. Saisis d’abord l’adresse du site ou du serveur.'}
                </p>
              </div>
            </div>
          )}
        </div>
        <div className="optionFoot">
          {error && (
            <p role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </p>
          )}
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
