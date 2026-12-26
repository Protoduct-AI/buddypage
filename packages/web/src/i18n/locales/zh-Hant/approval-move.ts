import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveZhHant: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': '代理程式希望將一個內容移到共用專案中',
  'approval.move.lead': '如果您核准，此專案的所有成員都可以開啟它。',
  'approval.move.details': '移動的內容',
  'approval.move.destination': '目標位置',
  'approval.move.members': '{count} 位成員',
  'approval.move.guests': '組織外部的人也可以看到它',
  'approval.move.hidden': '您目前無法檢視目標位置。',
  'approval.move.binding': '基於第 {n} 號。如果此後該內容的位置、共用或標題發生變更，此要求將失效。',
  'approval.state.approved.bodyMove': '內容已移動。',
}
