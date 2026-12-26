import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveEs: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': 'Un agente quiere mover un elemento a un proyecto compartido',
  'approval.move.lead': 'Si lo aprueba, todos en este proyecto podrán abrirlo.',
  'approval.move.details': 'El movimiento',
  'approval.move.destination': 'Destino',
  'approval.move.members': '{count, plural, one {# miembro} other {# miembros}}',
  'approval.move.guests': 'Las personas ajenas a la organización también pueden verlo',
  'approval.move.hidden': 'Ahora no puede ver el destino.',
  'approval.move.binding':
    'Basado en el número {n}. Si después cambian la ubicación, el uso compartido o el título del elemento, la solicitud deja de ser válida.',
  'approval.state.approved.bodyMove': 'El elemento se movió.',
}
