import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageKo: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': '페이지',
  'approval.title.pageEdit': '에이전트가 공개 공유된 페이지를 변경하려고 합니다',
  'approval.page.lead':
    '이 페이지는 공개 링크로 공유되어 있습니다. 승인하면 링크가 있는 사람에게 변경된 페이지가 표시되고, 그 코드가 그 사람들의 화면에서 실행됩니다.',
  'approval.page.binding':
    '승인하기 전에 공유 또는 제목이 변경되면 이 요청은 더 이상 사용할 수 없습니다. 교체할 텍스트가 정확히 한 곳에만 있지 않게 된 경우에도 실행되지 않습니다.',
  'approval.page.bindingVersion':
    '승인하기 전에 페이지 소스나 형식이 조금이라도 변경되거나, 공유 또는 제목이 변경되면 이 요청은 더 이상 사용할 수 없습니다.',
  'approval.page.create': '아래의 형식과 소스가 빈 페이지에 들어갑니다.',
  'approval.page.summary': '교체 {replaced} · 다시 작성 {rewritten} · 형식 {format}',
  'approval.page.format': '형식: {before} → {after}',
  'approval.page.details': '변경된 위치({n})',
  'approval.page.hunk': '위치 {n}',
  'approval.page.line': '{line}번째 줄부터',
  'approval.page.removed': '제거된 텍스트',
  'approval.page.added': '추가된 텍스트',
  'approval.page.context': '주변(변경 없음)',
  'approval.page.clipped': '…(줄임)',
  'approval.page.empty': '(없음)',
  'approval.page.coarse':
    '이 위치는 너무 커서 범위를 좁힐 수 없습니다. 제거된 텍스트와 추가된 텍스트에 변경되지 않은 텍스트도 포함되어 있습니다.',
  'approval.page.spaces':
    '공백만 바뀐 변경과 줄 끝의 공백은, 공백은 “·”, 탭은 “→”, 줄바꿈은 “↵”, 그 밖의 공백(줄바꿈 없는 공백 등)은 ⟦U+00A0⟧ 형식으로 표시됩니다.',
  'approval.page.none': '소스는 변경되지 않습니다.',
  'approval.page.code':
    '소스는 텍스트로 표시되며 여기에서는 실행되지 않습니다. 승인하면 페이지를 여는 사람의 화면에서 격리된 프레임 안에서 실행됩니다.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid 다이어그램',
  'approval.state.approved.bodyPage': '페이지가 변경되었습니다.',
  'approval.state.notCarriedOut.bodyPage':
    '승인을 받았지만 변경이 이루어졌는지 확인할 수 없습니다. 페이지를 열어 확인하고, 변경되지 않았다면 에이전트에게 다시 요청해 달라고 하세요.',
  'approval.invalid.content_changed_page':
    '요청 후에 페이지가 변경되어 요청대로 적용할 수 없습니다(교체할 텍스트가 없어졌거나 여러 곳에 있게 되었거나, 소스 또는 형식이 변경되었습니다).',
}
