import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveZhHans: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': '智能体希望将一个内容移到共享项目中',
  'approval.move.lead': '如果您批准，此项目的所有成员都可以打开它。',
  'approval.move.details': '移动的内容',
  'approval.move.destination': '目标位置',
  'approval.move.members': '{count} 名成员',
  'approval.move.guests': '组织外部的人也可以看到它',
  'approval.move.hidden': '您目前无法查看目标位置。',
  'approval.move.binding': '基于第 {n} 号。如果此后该内容的位置、共享或标题发生变更，此请求将失效。',
  'approval.state.approved.bodyMove': '内容已移动。',
}
