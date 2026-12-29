import { useState, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { Proof } from '../src/evolution.ts'
import { Pager } from './pager.tsx'

const pageSize = 8

type Props = {
  proofs: Proof[]
  /** Dépasse leur nombre quand seules les premières sont là. */
  total?: number
  /** Ces preuves viennent du premier de deux audits. */
  past?: boolean
  /** Adresses qui ont une fiche dans l’audit ouvert. */
  urls: Set<string>
  inspect: (url: string) => void
  /** Suite du titre, comme le nombre de preuves ignorées. */
  note?: string
  /** Preuve à montrer en retrait. */
  dim?: (proof: Proof) => boolean
  /** Actions sur une preuve, dans une troisième colonne. */
  tools?: (proof: Proof) => ReactNode
}

/** Preuves d’un constat ou d’un changement, par huit. */
export function Proofs({
  proofs,
  total = proofs.length,
  past,
  urls,
  inspect,
  note,
  dim,
  tools,
}: Props) {
  const [offset, setOffset] = useState(0)
  const link = (url: string) =>
    urls.has(url) ? (
      <button className="proofLink" onClick={() => inspect(url)} title="Ouvrir la fiche URL">
        <bdi>{url}</bdi> <ArrowUpRight size={13} />
      </button>
    ) : (
      <bdi>{url}</bdi>
    )
  return (
    <>
      <div className="proofHead">
        <h3>
          {total === 1 ? '1 preuve' : total.toLocaleString('fr-FR') + ' preuves'}
          {note && <small>{note}</small>}
        </h3>
        <Pager offset={offset} size={pageSize} total={proofs.length} move={setOffset} what="Preuves" />
      </div>
      {proofs.slice(offset, offset + pageSize).map((proof, i) => {
        const { url, target, before, after, evidence } = proof
        return (
          <div
            className="proofItem"
            key={offset + i}
            data-tools={!!tools || undefined}
            data-dim={dim?.(proof) || undefined}
          >
            <div>
              {link(url)}
              {target && <div className="proofTarget">Cible {link(target)}</div>}
              {/* Une page ajoutée ou retirée n’a qu’un titre. Un texte modifié en a deux, à comparer. */}
              {(before === undefined) !== (after === undefined) && (
                <div className="proofTarget">{before ?? after}</div>
              )}
            </div>
            {before !== undefined && after !== undefined ? (
              <dl className="proofEdit">
                <dt>Avant</dt>
                <dd>{before || <i>vide</i>}</dd>
                <dt>Après</dt>
                <dd>{after || <i>vide</i>}</dd>
              </dl>
            ) : (
              <span>
                {past && 'Avant · '}
                {evidence}
              </span>
            )}
            {tools?.(proof)}
          </div>
        )
      })}
      {total > proofs.length && (
        <p>Sillage montre les {proofs.length.toLocaleString('fr-FR')} premières preuves.</p>
      )}
    </>
  )
}
