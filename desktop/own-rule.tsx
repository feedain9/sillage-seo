import { useDeferredValue, useId, useMemo, useState } from 'react'
import {
  fields,
  isNumber,
  needsValue,
  readRule,
  testsOf,
  tests,
  written,
  type Field,
  type OwnRule,
  type RuleText,
  type Test,
} from '../src/own-rules.ts'
import { nextCode, untouched, withRule, type Triage } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import { priority } from './priority.ts'
import { forgetDraft, useDraft } from './use-draft.ts'
import { useEscapeDetail } from './use-escape.ts'
import { audited } from './use-triage.ts'

const blank: RuleText = {
  title: '',
  severity: 'warning',
  field: 'title',
  test: 'lacks',
  value: '',
  only: '',
  fix: '',
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Contrôle invalide.')
const pages = (n: number) => n.toLocaleString('fr-FR') + (n > 1 ? ' pages' : ' page')

/** Ce que le contrôle trouverait dans l’audit ouvert, avant de l’enregistrer. */
function tried(rule: OwnRule, data: Crawl) {
  const { stats } = audited(data, { ...untouched, rules: [rule] })
  const { affected, checked, unknown } = stats.find(({ code }) => code === rule.code)!
  if (!checked && !unknown) return 'Aucune page HTML lue à cet endroit.'
  const found = affected
    ? `Signale ${pages(affected)} sur ${checked.toLocaleString('fr-FR')} dans cet audit.`
    : 'Ne signale aucune page dans cet audit.'
  return found + (unknown ? ` ${pages(unknown)} sans données suffisantes.` : '')
}

type Props = {
  data: Crawl
  id: number
  triage: Triage
  /** Contrôle à modifier. Absent pour en créer un. */
  rule?: OwnRule
  save: (rule: OwnRule) => void
  close: () => void
}
export function OwnRuleForm({ data, id, triage, rule, save, close }: Props) {
  const code = rule?.code ?? nextCode(triage)
  const draft = 'contrôle ' + (rule?.code ?? '')
  const [text, setText] = useDraft<RuleText>(id, draft, () => (rule ? written(rule) : blank))
  const [error, setError] = useState('')
  const hint = useId()
  useEscapeDetail(true, close)
  function edit(changes: Partial<RuleText>) {
    setText({ ...text, ...changes })
    setError('')
  }
  const { field } = text
  const test = testsOf(field).find((known) => known === text.test) ?? testsOf(field)[0]
  const settled = useDeferredValue(text)
  const preview = useMemo(() => {
    try {
      const rule = readRule(settled, data.seed, code)
      return { title: rule.title, told: tried(rule, data) }
    } catch (e) {
      return { title: '', told: errorText(e) }
    }
  }, [settled, data, code])
  function submit() {
    try {
      const next = readRule(text, data.seed, code)
      withRule(triage, next)
      forgetDraft(id, draft, text)
      save(next)
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <form
      className="ownRule"
      aria-label={rule ? 'Modifier le contrôle' : 'Créer un contrôle'}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <label>
        Donnée
        <select
          autoFocus
          aria-label="Donnée"
          value={field}
          onChange={(e) => edit({ field: e.target.value as Field })}
        >
          {Object.entries(fields).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Condition
        <select
          aria-label="Condition"
          value={test}
          onChange={(e) => edit({ test: e.target.value as Test })}
        >
          {testsOf(field).map((key) => (
            <option key={key} value={key}>
              {tests[key]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Valeur
        <input
          type="text"
          spellCheck={false}
          inputMode={isNumber(field) ? 'decimal' : undefined}
          disabled={!needsValue(test)}
          placeholder={!needsValue(test) ? 'Sans objet' : isNumber(field) ? '300' : 'Texte à chercher'}
          value={needsValue(test) ? text.value : ''}
          onChange={(e) => edit({ value: e.target.value })}
        />
      </label>
      <label>
        Gravité
        <select
          aria-label="Gravité"
          value={text.severity}
          onChange={(e) => edit({ severity: e.target.value as OwnRule['severity'] })}
        >
          {Object.entries(priority).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="wide">
        Nom
        <input
          type="text"
          maxLength={100}
          placeholder={preview.title || 'La condition sert de nom'}
          value={text.title}
          onChange={(e) => edit({ title: e.target.value })}
        />
      </label>
      <label className="wide">
        Dossiers, un par ligne
        <textarea
          rows={1}
          spellCheck={false}
          wrap="off"
          placeholder="Tout le site"
          value={text.only}
          onChange={(e) => edit({ only: e.target.value })}
        />
      </label>
      <label className="full">
        Quoi faire
        <input
          type="text"
          maxLength={500}
          placeholder="Consigne à montrer avec les pages signalées"
          value={text.fix}
          onChange={(e) => edit({ fix: e.target.value })}
        />
      </label>
      <div className="full">
        <p id={hint} role={error ? 'alert' : 'status'}>
          {error || preview.told}
        </p>
        <button
          type="button"
          onClick={() => {
            forgetDraft(id, draft, text)
            close()
          }}
        >
          Annuler
        </button>
        <button className="primary" aria-describedby={hint}>
          {rule ? 'Enregistrer' : 'Créer'}
        </button>
      </div>
    </form>
  )
}
