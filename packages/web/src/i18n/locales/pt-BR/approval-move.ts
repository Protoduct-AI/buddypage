import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMovePtBr: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': 'Um agente quer mover um item para um projeto compartilhado',
  'approval.move.lead': 'Se você aprovar, todos neste projeto poderão abri-lo.',
  'approval.move.details': 'A movimentação',
  'approval.move.destination': 'Destino',
  'approval.move.members': '{count, plural, one {# membro} other {# membros}}',
  'approval.move.guests': 'Pessoas de fora da organização também podem vê-lo',
  'approval.move.hidden': 'Você não pode ver o destino agora.',
  'approval.move.binding':
    'Baseado no número {n}. Se o local, o compartilhamento ou o título do item mudar depois disso, o pedido se torna inválido.',
  'approval.state.approved.bodyMove': 'O item foi movido.',
}
