import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveEn: Record<keyof typeof approvalMoveJa, string> = {
  'approval.title.move': 'An agent wants to move an item into a shared project',
  'approval.move.lead': 'If you approve, everyone in this project can open it.',
  'approval.move.details': 'The move',
  'approval.move.destination': 'Destination',
  'approval.move.members': '{count, plural, one {# member} other {# members}}',
  'approval.move.guests': 'People outside the organization can see it too',
  'approval.move.hidden': 'You cannot see the destination now.',
  'approval.move.binding':
    'Based on number {n}. If the place, sharing or title of the item changes after this, the request becomes invalid.',
  'approval.state.approved.bodyMove': 'The item was moved.',
}
