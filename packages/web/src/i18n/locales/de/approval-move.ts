import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveDe: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': 'Ein Agent möchte ein Element in ein geteiltes Projekt verschieben',
  'approval.move.lead': 'Wenn Sie genehmigen, können alle in diesem Projekt es öffnen.',
  'approval.move.details': 'Die Verschiebung',
  'approval.move.destination': 'Ziel',
  'approval.move.members': '{count, plural, one {# Mitglied} other {# Mitglieder}}',
  'approval.move.guests': 'Auch Personen außerhalb der Organisation können es sehen',
  'approval.move.hidden': 'Sie können das Ziel derzeit nicht sehen.',
  'approval.move.binding':
    'Basiert auf Nummer {n}. Wenn sich danach Ort, Teilen oder Titel des Elements ändern, wird die Anfrage ungültig.',
  'approval.state.approved.bodyMove': 'Das Element wurde verschoben.',
}
