import { useEffect, useState } from 'react'
import { agentVisits } from '../src/agents.ts'
import { quote } from '../src/shell.ts'
import type { Snapshot } from './bridge.ts'
import { CopyAction } from './copy-action.tsx'
import { useDraft } from './use-draft.ts'

const api = window.sillage
type Paths = Awaited<ReturnType<typeof api.mcpPaths>>
type Source = 'demo' | 'workspace' | 'history'
const launcher = ({ node, server }: Paths) => (node ? quote(node) : 'node') + ' ' + quote(server)
const clients = {
  Codex: {
    add: 'codex mcp add sillage -- ',
    remove: 'codex mcp remove sillage',
    scope: 'La connexion sera disponible dans tous tes projets Codex.',
  },
  'Claude Code': {
    add: 'claude mcp add --transport stdio --scope local sillage -- ',
    remove: 'claude mcp remove sillage --scope local',
    scope: 'La connexion est limitée au projet courant.',
  },
  Paradev: {
    add: 'pdev mcp add sillage --local --exposure direct -- ',
    remove: 'pdev mcp remove sillage --local',
    scope: 'Paradev écrit dans .paradev/mcp.json du projet. Garde ce fichier privé.',
  },
  'JSON · stdio': {
    scope: 'Ajoute l’entrée sillage à la section mcpServers de ton client local.',
  },
  'VS Code': {
    scope:
      'Pour le format historique de VS Code, ajoute sillage dans servers. Pour Copilot avec mcpServers, choisis JSON · stdio.',
  },
}
type Client = keyof typeof clients

function connection(paths: Paths, client: Client, source: Source, id: number) {
  const options =
    source === 'history' ? ['--history', paths.history, '--id', String(id)] : ['--' + source]
  const config = clients[client]
  if ('add' in config) {
    const flags =
      source === 'history' ? '--history ' + quote(paths.history) + ' --id ' + id : options[0]
    return config.add + launcher(paths) + ' ' + flags
  }
  const server = { command: paths.node ?? 'node', args: [paths.server, ...options] }
  return JSON.stringify(
    client === 'VS Code'
      ? { servers: { sillage: { type: 'stdio', ...server } } }
      : { mcpServers: { sillage: server } },
    null,
    2,
  )
}

function Snippet({ title, text, json = false }: { title: string; text: string; json?: boolean }) {
  return (
    <div className="connectorRow">
      <div>
        <h3>{title}</h3>
        <CopyAction key={text} text={text} label={json ? 'Copier le JSON' : 'Copier la commande'} />
      </div>
      <code>{text}</code>
    </div>
  )
}

function ProjectSite({ paths, id }: { paths: Paths; id: number }) {
  const [address, setAddress] = useDraft(id, 'mcp.address', '')
  const [limit, setLimit] = useDraft(id, 'mcp.limit', 100)
  const url = URL.parse(address.trim())
  const valid =
    url && /^https?:\/\/[^/?#@\s\\]+\/?$/i.test(address.trim()) && url.href === url.origin + '/'
  return (
    <>
      <h2>Autoriser le site d’un projet</h2>
      <p>
        Au premier crawl, l’agent te demande ton accord ou te donne la commande à exécuter. Tu peux
        aussi autoriser le site d’avance. Les worktrees d’un même dépôt partagent ce choix.
      </p>
      <label className="mcpField">
        Origine autorisée
        <input
          type="url"
          placeholder="https://exemple.fr"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </label>
      <label className="mcpField">
        Limite par crawl
        <select value={limit} onChange={(e) => setLimit(+e.target.value)}>
          {[20, 100, 500, 1000].map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString('fr-FR')} URL
            </option>
          ))}
        </select>
      </label>
      {valid ? (
        <Snippet
          title="Dans le Terminal, depuis le dossier du projet"
          text={launcher(paths) + ' site ' + quote(url.origin) + ' --max-pages ' + limit}
        />
      ) : (
        address && (
          <p role="alert">Indique une origine HTTP ou HTTPS sans chemin, identifiant ni paramètre.</p>
        )
      )}
      <p>
        L’agent peut alors explorer cette seule origine et lire ses audits enregistrés dans Sillage.
        Sans autorisation, il ne voit que la démonstration. Dans le même dossier, <code>status</code>{' '}
        affiche le choix et <code>reset</code> le retire. L’effet est immédiat.
      </p>
      <p>
        {api.native
          ? `Chaque crawl d’un agent s’ajoute à ton historique, sous son nom. Sillage garde les ${agentVisits} derniers de chaque site en ligne, et les ${agentVisits} derniers sur l’ensemble des serveurs.`
          : 'Chaque crawl d’un agent s’ajoute à l’historique de Sillage Native. Cette version ne l’affiche pas.'}
      </p>
      <p>
        Un serveur local ou une préproduction demande un accord séparé, au premier crawl. Pour
        l’accorder d’avance à tous les serveurs de ce Mac, remplace <code>site</code> et la suite de la
        commande par <code>server localhost</code>.
      </p>
      <p className="privacyNote">
        L’agent peut transmettre les résultats à son fournisseur. L’accès reste actif après la fermeture
        de Sillage.
      </p>
    </>
  )
}

function OtherClient({ paths, id }: { paths: Paths; id: number }) {
  const [source, setSource] = useDraft<Source>(id, 'mcp.source', 'workspace')
  const [client, setClient] = useDraft<Client>(id, 'mcp.client', 'JSON · stdio')
  const config = clients[client]
  const cli = 'add' in config
  return (
    <div className="mcpManual">
      <h2>Configurer un client à la main</h2>
      <p>
        Pour un autre agent compatible stdio, un seul projet ou un seul audit. Garde les chemins
        personnels privés.
      </p>
      <label className="mcpField">
        Source MCP
        <select value={source} onChange={(e) => setSource(e.target.value as Source)}>
          <option value="workspace">Site par projet · démo par défaut</option>
          <option value="demo">Démonstration · lecture seule</option>
          {id > 0 && <option value="history">Audit n° {id} · lecture seule</option>}
        </select>
      </label>
      <p>
        {source === 'workspace'
          ? 'Le dossier de lancement du serveur détermine le projet.'
          : source === 'history'
            ? 'L’agent pourra consulter cet audit, y compris les titres et les chemins. Les paramètres des URL sont masqués.'
            : 'L’agent pourra consulter les données fictives de Maison Orme. Aucun accès à tes audits ou au réseau via Sillage.'}
      </p>
      <div className="mcpClients" role="group" aria-label="Client MCP">
        {(Object.keys(clients) as Client[]).map((name) => (
          <button key={name} aria-pressed={client === name} onClick={() => setClient(name)}>
            {name}
          </button>
        ))}
      </div>
      <p>{config.scope}</p>
      <Snippet
        title={cli ? 'Dans le Terminal, depuis le dossier du projet' : 'Configuration du client'}
        text={connection(paths, client, source, id)}
        json={!cli}
      />
      <p>
        {cli ? (
          <>
            Pour retirer cette connexion, exécute <code>{config.remove}</code> dans le même dossier.
          </>
        ) : (
          'Pour retirer cette connexion, supprime l’entrée sillage de la configuration du client.'
        )}
      </p>
    </div>
  )
}

export function Mcp({ snapshot }: { snapshot: Snapshot }) {
  const [paths, setPaths] = useState<Paths>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void api.mcpPaths().then(setPaths, () => setFailed(true))
  }, [])
  return (
    <section className="integration">
      <h1>Serveur MCP</h1>
      <p>
        Tes agents peuvent auditer un site avec Sillage depuis n’importe quel projet.{' '}
        {api.native
          ? 'Node.js est fourni avec Sillage Native.'
          : 'Node.js 24.13 ou plus récent est nécessaire.'}
      </p>
      {failed && <p role="alert">Impossible de localiser le serveur MCP dans l’application.</p>}
      {paths && (
        <>
          <h2>Installer dans tous tes agents</h2>
          <Snippet title="Une fois, dans le Terminal" text={launcher(paths) + ' install'} />
          <p>
            La commande configure Codex, Claude Code et Paradev s’ils sont installés, pour tous tes
            projets. Ajoute <code>--dry-run</code> pour voir les changements sans les appliquer, ou
            remplace <code>install</code> par <code>uninstall</code> pour les retirer.
          </p>
          <p>Ouvre ensuite une nouvelle session de l’agent dans un projet et demande-lui par exemple</p>
          <blockquote>
            Audite le site de ce projet avec Sillage. Classe les problèmes, cite les preuves et propose
            les correctifs sans modifier les fichiers.
          </blockquote>
          <ProjectSite paths={paths} id={snapshot.id} />
          <OtherClient paths={paths} id={snapshot.id} />
        </>
      )}
    </section>
  )
}
