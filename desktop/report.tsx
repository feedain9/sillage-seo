import { useMemo, useState } from 'react'
import { ArrowUpRight, Download, FileText } from 'lucide-react'
import {
  reportModel,
  defaultReportOptions,
  reportSections,
  reportPriorities,
  type ReportOptions,
} from '../src/report.ts'
import type { Triage } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import { useDraft } from './use-draft.ts'
import { useEscapeHold } from './use-escape.ts'
import { audited } from './use-triage.ts'
import './report.css'

type Props = { data: Crawl; id: number; triage: Triage; inspect: (url: string) => void }
type Section = ReportOptions['sections'][number]
export function ReportPanel(props: Props) {
  return <Editor key={props.id} {...props} />
}
function Editor({ data, id, triage, inspect }: Props) {
  const [options, setOptions] = useDraft<ReportOptions>(id, 'report', defaultReportOptions)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  useEscapeHold(saving)
  const { model, error } = useMemo(() => {
    try {
      return { model: reportModel(data, options, triage, () => audited(data, triage)) }
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Aperçu indisponible.' }
    }
  }, [data, options, triage])
  function edit(changes: Partial<ReportOptions>) {
    setOptions({ ...options, ...changes })
    setStatus('')
  }
  async function save(format: 'html' | 'pdf') {
    if (!model || saving) return
    setSaving(true)
    setStatus('Création du rapport…')
    try {
      const saved = await window.sillage.saveReportFile(id, options, format, triage)
      setStatus(saved ? 'Rapport ' + format.toUpperCase() + ' exporté.' : 'Export annulé.')
    } catch (e) {
      // Sillage Native dit ce qui a manqué. Electron rend l’erreur du système, en anglais.
      const reason = window.sillage.native && String(e)
      setStatus(reason || 'Export impossible. Vérifie le dossier de destination.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="reportPanel">
      <div className="reportBar">
        <h1>Rapport personnalisé</h1>
        <button disabled={!model || saving} onClick={() => save('html')}>
          <Download size={15} />
          Exporter HTML
        </button>
        <button className="primary" disabled={!model || saving} onClick={() => save('pdf')}>
          <FileText size={15} />
          Exporter PDF
        </button>
      </div>
      <p>
        Prépare un rapport autonome à partir de {id ? 'l’audit n° ' + id : 'la démonstration'}. Le
        fichier est créé sur cet appareil.
      </p>
      <div role="status">{status || error}</div>
      <div className="reportGrid">
        <fieldset disabled={saving} className="reportForm">
          <legend>Personnalisation</legend>
          <label>
            Agence
            <input
              placeholder="Sillage"
              value={options.agency}
              maxLength={100}
              onChange={(e) => edit({ agency: e.target.value })}
            />
          </label>
          <label>
            Client
            <input
              placeholder="Nom du client"
              value={options.client}
              maxLength={100}
              onChange={(e) => edit({ client: e.target.value })}
            />
          </label>
          <fieldset>
            <legend>Sections</legend>
            {(Object.keys(reportSections) as Section[]).map((section) => (
              <label key={section} className="reportCheck">
                <input
                  type="checkbox"
                  checked={options.sections.includes(section)}
                  onChange={(e) =>
                    edit({
                      sections: e.target.checked
                        ? [...options.sections, section]
                        : options.sections.filter((s) => s !== section),
                    })
                  }
                />
                {reportSections[section]}
              </label>
            ))}
          </fieldset>
          <label>
            Filtrer les URL
            <input
              type="search"
              value={options.filter}
              placeholder="Ex. /collection"
              maxLength={256}
              onChange={(e) => edit({ filter: e.target.value })}
            />
          </label>
          <div className="reportSelect">
            <label>
              Priorité
              <select
                value={options.priority}
                disabled={model?.showRows === false}
                onChange={(e) => edit({ priority: e.target.value as ReportOptions['priority'] })}
              >
                {Object.entries(reportPriorities).map(([v, label]) => (
                  <option key={v} value={v}>
                    {v === 'all' ? 'Toutes' : label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Lignes max.
              <input
                type="number"
                disabled={model?.showRows === false}
                value={options.limit || ''}
                min={1}
                max={500}
                step={1}
                onChange={(e) => edit({ limit: Number(e.target.value) })}
              />
            </label>
          </div>
          <label className="reportCheck">
            <input
              type="checkbox"
              checked={options.redact}
              onChange={(e) => edit({ redact: e.target.checked })}
            />
            Masquer les paramètres d’URL
          </label>
          <p>Les chemins restent visibles. Vérifie les informations sensibles avant tout partage.</p>
          <button type="button" onClick={() => edit(defaultReportOptions)}>
            Réinitialiser
          </button>
        </fieldset>
        <div className="reportScreen">
          <div>
            <strong>Aperçu</strong>
            <span>Extrait du document</span>
          </div>
          {!model ? (
            <p>{error}</p>
          ) : (
            <article className="reportPaper">
              <strong>{model.agency}</strong>
              <h2>Rapport d’audit{model.client && ' · ' + model.client}</h2>
              <p>{model.site}</p>
              <p>
                {model.created} · Règles {model.rules} · {model.mode}
              </p>
              <p>{model.coverage}</p>
              <p>{model.scope}</p>
              {model.notes && <p>{model.notes}</p>}
              {model.summary && (
                <>
                  <h3>Synthèse</h3>
                  <div className="reportNumbers">
                    {model.summary.map(([key, n]) => (
                      <div key={key}>
                        <b>{n}</b>
                        {key}
                      </div>
                    ))}
                  </div>
                </>
              )}
              {model.geo && (
                <>
                  <h3>Audit GEO</h3>
                  {model.geo.summary.observed ? (
                    <>
                      <p>
                        Refus à au moins un robot de recherche IA · {model.geo.summary.searchBlocked}{' '}
                        URL sur {model.geo.summary.observed}.
                      </p>
                      <p>
                        Documents HTML · {model.geo.summary.documents}. Pages avec JSON-LD ·{' '}
                        {model.geo.summary.jsonLd}. Pages avec erreur JSON ·{' '}
                        {model.geo.summary.invalidJson}. Pages avec référence externe potentielle ·{' '}
                        {model.geo.summary.sources}.
                      </p>
                      <p>Ces indices ne prédisent aucune citation.</p>
                    </>
                  ) : (
                    <p>
                      {model.geo.summary.total
                        ? 'Signaux GEO inconnus pour cette capture.'
                        : 'Aucune URL dans cette sélection.'}
                    </p>
                  )}
                </>
              )}
              {model.showActions && (
                <>
                  <h3>Plan d’action</h3>
                  {model.actions.length ? (
                    <ul>
                      {model.actions.slice(0, 3).map(([action, n]) => (
                        <li key={action}>
                          {action} <b>· {n} URL</b>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>Aucune action dans cette sélection.</p>
                  )}
                  {model.actions.length > 3 && (
                    <p>Actions supplémentaires dans le rapport · {model.actions.length - 3}</p>
                  )}
                </>
              )}
              {model.showRows && (
                <>
                  <h3>
                    {model.showSeo
                      ? model.geo
                        ? 'Constats SEO et GEO par URL'
                        : 'Constats SEO par URL'
                      : model.geo
                        ? 'Constats GEO par URL'
                        : 'Actions par URL'}
                  </h3>
                  <p>
                    {model.rows.length} URL dans le rapport sur {model.total}. La priorité s’applique
                    aux constats et aux actions.
                  </p>
                  {model.rows.slice(0, 5).map((row) => (
                    <div className="reportRecord" key={row.position}>
                      <span>
                        {row.priority === 'info'
                          ? 'Observation'
                          : 'Priorité ' + reportPriorities[row.priority].toLowerCase()}{' '}
                        · {row.status ? 'HTTP ' + row.status : 'Sans statut HTTP'}
                      </span>
                      <button onClick={() => inspect(data.pages[row.position].url)}>
                        <span>{row.url}</span>
                        <ArrowUpRight size={14} />
                      </button>
                      {!!row.labels.length && <p>{row.labels.join(' · ')}</p>}
                      {row.detail && <p>{row.detail}</p>}
                    </div>
                  ))}
                  {model.rows.length > 5 && <p>+ {model.rows.length - 5} URL dans le rapport.</p>}
                </>
              )}
            </article>
          )}
        </div>
      </div>
    </section>
  )
}
