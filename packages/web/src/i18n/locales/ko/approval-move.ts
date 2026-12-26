import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveKo: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': '에이전트가 항목을 공유 프로젝트로 이동하려고 합니다',
  'approval.move.lead': '승인하면 이 프로젝트의 모든 사람이 열 수 있습니다.',
  'approval.move.details': '이동 내용',
  'approval.move.destination': '이동할 위치',
  'approval.move.members': '멤버 {count}명',
  'approval.move.guests': '조직 외부 사람도 볼 수 있습니다',
  'approval.move.hidden': '지금은 이동할 위치를 볼 수 없습니다.',
  'approval.move.binding':
    '번호 {n}을(를) 기준으로 합니다. 이후 항목의 위치, 공유 또는 제목이 변경되면 이 요청은 무효가 됩니다.',
  'approval.state.approved.bodyMove': '항목이 이동되었습니다.',
}
