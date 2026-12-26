import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveFr: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': 'Un agent souhaite déplacer un élément vers un projet partagé',
  'approval.move.lead': 'Si vous approuvez, tous les membres de ce projet pourront l’ouvrir.',
  'approval.move.details': 'Le déplacement',
  'approval.move.destination': 'Destination',
  'approval.move.members': '{count, plural, one {# membre} other {# membres}}',
  'approval.move.guests': 'Les personnes extérieures à l’organisation peuvent aussi le voir',
  'approval.move.hidden': 'Vous ne pouvez pas voir la destination pour le moment.',
  'approval.move.binding':
    'Basé sur le numéro {n}. Si l’emplacement, le partage ou le titre de l’élément change ensuite, la demande devient invalide.',
  'approval.state.approved.bodyMove': 'L’élément a été déplacé.',
}
