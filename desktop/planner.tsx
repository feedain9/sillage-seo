import { useEffect, useState } from 'react'
import { ArrowUpRight, Settings2, Trash2, TriangleAlert } from 'lucide-react'
import type { Entry } from '../src/history.ts'
import type { Plan, ScheduleAction, Visit } from '../src/schedule.ts'
import { entries as lines, listLimit, readScope, scopeNotes } from '../src/scope.ts'
import { standalone } from '../src/technical-server.ts'
import { typedUrl } from '../src/urls.ts'
import type { Snapshot } from './bridge.ts'
import { badges, choicesOf, ScanOptions, siteKeys, untouched, without } from './scan-options.tsx'
import type { Choices, SiteKey } from './scan-options.tsx'
import { forgetDraft, useDraft } from './use-draft.ts'
import { useEscapeDetail, useEscapeHold } from './use-escape.ts'

const api = window.sillage

function tomorrow() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const date = (t: number) =>
  new Date(t).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
const origin = (address: string) => URL.parse(typedUrl(address))?.origin
const cadences = { daily: 'Chaque jour', weekly: 'Chaque semaine' } as const
type Form = {
  address: string
  limit: number
  cadence: Plan['cadence']
  when: string
  choices: Choices
  /** Réglages repris de l’audit et propres à son site. Une autre adresse les fait disparaître. */
  inherited: readonly SiteKey[]
}

/** Un serveur local ou une préproduction ne se planifie pas. Il peut être éteint à l’heure de la visite. */
function proposed(snapshot: Snapshot): Form {
  const { id, data } = snapshot
  const online = !!id && !standalone(data)
  const choices = without(choicesOf(snapshot), ['server'])
  return {
    address: online ? data.seed : '',
    limit: (id && !data.agent && data.limit) || 20,
    cadence: 'daily',
    when: tomorrow(),
    choices: online ? choices : without(choices, siteKeys),
    inherited: siteKeys,
  }
}

type Props = {
  snapshot: Snapshot
  entries: Entry[]
  open: (id: number) => void
  consult: (visit: Visit) => void
}
export function Planner({ snapshot, entries, open, consult }: Props) {
  const { id } = snapshot
  const [initial] = useState(() => proposed(snapshot))
  // Seuls les champs modifiés se gardent. À la prochaine ouverture, la date proposée sera à jour.
  const [changes, setChanges] = useDraft<Partial<Form>>(id, 'plan', {})
  const form = { ...initial, ...changes }
  const edit = (next: Partial<Form>) => setChanges({ ...changes, ...next })
  const { address, limit, cadence, when, inherited } = form
  const elsewhere = origin(address) !== origin(initial.address)
  const choices = elsewhere ? without(form.choices, inherited) : form.choices
  const marks = badges(choices)
  const [settings, setSettings] = useState(false)
  const [visits, setVisits] = useState<Visit[]>([])
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(0)
  const [busy, setBusy] = useState(false)
  useEscapeHold(busy)
  useEscapeDetail(settings, () => setSettings(false))
  const running = visits.some((visit) => visit.state === 'running')
  const failed = (e: unknown) => setError(String(e).split('Error: ').pop() || 'Erreur locale.')
  useEffect(() => {
    const load = () => void api.schedule().then(setVisits, failed)
    load()
    return api.onSchedule(load)
  }, [])
  async function update(input: ScheduleAction) {
    setError('')
    setBusy(true)
    setConfirm(0)
    try {
      setVisits(await api.schedule(input))
      if (input.action === 'add') forgetDraft(id, 'plan', changes)
    } catch (e) {
      failed(e)
    } finally {
      setBusy(false)
    }
  }
  function plan() {
    const seed = typedUrl(address)
    const { scope, server: _, ...config } = choices
    try {
      const chosen = { ...config, scope: readScope(scope, seed) }
      void update({ action: 'add', plan: { ...chosen, seed, limit, cadence, start: +new Date(when) } })
    } catch (e) {
      failed(e)
    }
  }
  return (
    <section className="integration">
      <h1>Planification</h1>
      <p>
        Sillage vérifie les visites toutes les 30 secondes tant que la fenêtre reste ouverte. À la
        réouverture, une seule visite en retard est rattrapée par planification. Une nouvelle erreur ou
        un échec s’annonce dans la fenêtre et par une notification du Mac.
      </p>
      {settings && (
        <ScanOptions
          planned
          choices={choices}
          address={address}
          save={(next, _, site) => {
            setSettings(false)
            const { length } = lines(next.scope.list ?? '')
            edit({
              address: address.trim() || site,
              choices: next,
              inherited: untouched(choices, next, inherited),
              limit: length ? Math.max(limit, listLimit(length)) : limit,
            })
          }}
          close={() => setSettings(false)}
        />
      )}
      <form
        className="planner"
        onSubmit={(e) => {
          e.preventDefault()
          plan()
        }}
      >
        <label>
          Adresse à surveiller
          <input
            required
            type="text"
            spellCheck={false}
            placeholder="votre-site.fr"
            value={address}
            onChange={(e) => edit({ address: e.target.value })}
          />
        </label>
        <label>
          Limite d’URL
          <input
            required
            type="number"
            min={1}
            max={10000}
            value={limit || ''}
            onChange={(e) => edit({ limit: +e.target.value })}
          />
        </label>
        <label>
          Fréquence
          <select
            value={cadence}
            onChange={(e) => edit({ cadence: e.target.value as Plan['cadence'] })}
          >
            {Object.entries(cadences).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Première visite · heure locale
          <input
            type="datetime-local"
            required
            value={when}
            onChange={(e) => edit({ when: e.target.value })}
          />
        </label>
        <button
          type="button"
          className={'configure' + (marks.length ? ' on' : '')}
          onClick={() => setSettings(true)}
        >
          <Settings2 size={17} />
          Options du crawl
          {marks.length > 0 && <span>{marks.join(', ')}</span>}
        </button>
        <button type="submit" className="scheduleButton" disabled={busy}>
          Planifier
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <h2>Visites enregistrées · {visits.length}</h2>
      {!visits.length && (
        <p>
          Les résultats apparaîtront dans l’historique. Dès la deuxième visite, Sillage dit ici ce qui
          s’est dégradé.
        </p>
      )}
      {visits.map((visit) => (
        <Row
          key={visit.id}
          visit={visit}
          audits={entries}
          busy={busy}
          running={running}
          confirming={confirm === visit.id}
          confirm={(asked) => setConfirm(asked ? visit.id : 0)}
          act={(action) => void update({ action, id: visit.id })}
          open={open}
          consult={consult}
        />
      ))}
    </section>
  )
}

function Row({
  visit,
  audits,
  busy,
  running,
  confirming,
  confirm,
  act,
  open,
  consult,
}: {
  visit: Visit
  /** Audits encore dans l’historique. */
  audits: Entry[]
  busy: boolean
  /** Une visite planifiée est en cours, celle-ci ou une autre. */
  running: boolean
  confirming: boolean
  confirm: (asked: boolean) => void
  act: (action: 'enable' | 'pause' | 'remove' | 'run' | 'stop') => void
  open: (id: number) => void
  consult: Props['consult']
}) {
  const { seed, limit, cadence, enabled, next, state, last, auditId, message, alert, read } = visit
  const active = state === 'running'
  const settings = badges(visit).join(', ')
  const notes = scopeNotes(visit).join(' ')
  const due = !active && next <= Date.now() ? 'Attendue depuis le ' : 'Prochaine visite le '
  const kept = (id?: number) => audits.some((audit) => audit.id === id)
  // Après un échec, un problème déjà signalé et pas encore vu garde sa propre ligne.
  const told = !!alert && message.includes(alert.text)
  return (
    <div className="job">
      <div>
        <h3>{seed}</h3>
        <span>
          {cadences[cadence]} · {limit.toLocaleString('fr-FR')} URL
          {settings && ' · ' + settings}
        </span>
      </div>
      <p>{enabled ? due + date(next) : 'En pause'}</p>
      {notes && <p>{notes}</p>}
      {last && (
        <p role="status" className={told ? 'jobAlert' : undefined}>
          {told && <TriangleAlert size={14} />}
          {date(last)} · {message}
          {!!read && ` ${read} URL ${read > 1 ? 'lues' : 'lue'}.`}
        </p>
      )}
      {alert && !told && (
        <p className="jobAlert">
          <TriangleAlert size={14} />
          Pas encore vu · {alert.text}
        </p>
      )}
      <div className="jobButtons">
        {active ? (
          <button className="plainAction" onClick={() => act('stop')}>
            Arrêter la visite
          </button>
        ) : (
          <>
            {alert?.pair && kept(alert.pair.a) && kept(alert.pair.b) && (
              <button className="plainAction" onClick={() => consult(visit)}>
                Voir les changements <ArrowUpRight size={14} />
              </button>
            )}
            {auditId && kept(auditId) && (
              <button className="plainAction" onClick={() => open(auditId)}>
                Ouvrir l’audit <ArrowUpRight size={14} />
              </button>
            )}
            <button className="plainAction" disabled={busy || running} onClick={() => act('run')}>
              Exécuter maintenant
            </button>
            <button
              className="plainAction"
              disabled={busy}
              onClick={() => act(enabled ? 'pause' : 'enable')}
            >
              {enabled ? 'Mettre en pause' : 'Réactiver'}
            </button>
            <button
              className="plainAction"
              disabled={busy}
              onClick={() => (confirming ? act('remove') : confirm(true))}
            >
              <Trash2 size={14} />
              {confirming ? 'Confirmer la suppression' : 'Supprimer'}
            </button>
            {confirming && <button onClick={() => confirm(false)}>Annuler</button>}
          </>
        )}
      </div>
    </div>
  )
}
