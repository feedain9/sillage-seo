import { CircleAlert, Info, TriangleAlert } from 'lucide-react'

/** Gravités d’un contrôle, de la plus haute à la plus basse. */
export const priority = {
  error: { level: 0, label: 'Erreur', Icon: CircleAlert },
  warning: { level: 1, label: 'Avertissement', Icon: TriangleAlert },
  notice: { level: 2, label: 'Information', Icon: Info },
}
