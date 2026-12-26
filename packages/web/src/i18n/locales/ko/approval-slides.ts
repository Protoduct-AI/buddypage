import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesKo: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': '슬라이드',
  'approval.title.slidesEdit': '에이전트가 공개 공유된 슬라이드를 변경하려고 합니다',
  'approval.slides.lead':
    '이 슬라이드는 공개 링크로 공유되어 있습니다. 승인하면 링크가 있는 사람에게도 변경된 슬라이드가 표시됩니다.',
  'approval.slides.binding':
    '승인하기 전에 요청에서 지정한 슬라이드나 슬롯, 또는 그 뒤에 배치하는 기준 슬라이드가 변경되거나 삭제되거나, 공유 또는 제목이 변경되면 이 요청은 더 이상 사용할 수 없습니다.',
  'approval.slides.create': '아래의 모든 슬라이드가 빈 슬라이드 묶음에 배치됩니다.',
  'approval.slides.summary': '추가 {added} · 변경 {edited} · 순서 변경 {moved} · 삭제 {deleted}',
  'approval.slides.details': '변경되는 슬라이드({n})',
  'approval.slides.row': '슬라이드 변경 {n}',
  'approval.slides.number': '슬라이드 {n}',
  'approval.slides.none': '변경되는 슬라이드가 없습니다.',
  'approval.slides.change.add': '추가',
  'approval.slides.change.edit': '변경',
  'approval.slides.change.move': '순서 변경',
  'approval.slides.change.delete': '삭제',
  'approval.slides.layoutChange': '레이아웃: {before} → {after}',
  'approval.slides.moved': '순서상의 위치가 바뀝니다.',
  'approval.slides.empty': '(비어 있음)',
  'approval.slides.hiddenSlot':
    '숨겨진 슬롯(이 레이아웃에서는 표시되지 않지만 내용은 보관되며 레이아웃을 바꾸면 표시됩니다)',
  'approval.slides.slot.title': '제목',
  'approval.slides.slot.subtitle': '부제목',
  'approval.slides.slot.body': '본문',
  'approval.slides.slot.body2': '본문(오른쪽)',
  'approval.slides.slot.image': '이미지',
  'approval.slides.slot.notes': '발표자 노트',
  'approval.slides.chapter': '챕터',
  'approval.slides.layout.title': '제목',
  'approval.slides.layout.section': '섹션',
  'approval.slides.layout.content': '제목 및 본문',
  'approval.slides.layout.two_column': '2단',
  'approval.slides.layout.image_left': '왼쪽에 이미지',
  'approval.slides.layout.image_right': '오른쪽에 이미지',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'HTML 소스(변경되는 부분)',
  'approval.slides.deck': '덱 전체(테마와 공통 CSS)',
  'approval.slides.css': '공통 CSS(변경되는 부분)',
  'approval.slides.themeDefault': '(기본값)',
  'approval.slides.theme.colors': '색상',
  'approval.slides.theme.fonts': '글꼴',
  'approval.slides.theme.space': '간격',
  'approval.slides.theme.radius': '모서리 둥글기',
  'approval.state.approved.bodySlides': '슬라이드가 변경되었습니다.',
  'approval.state.notCarriedOut.bodySlides':
    '승인을 받았지만 변경이 이루어졌는지 확인할 수 없습니다. 슬라이드를 열어 확인하고, 변경되지 않았다면 에이전트에게 다시 요청해 달라고 하세요.',
  'approval.invalid.content_changed_slides':
    '요청 후에 요청에서 지정한 슬라이드나 슬롯, 또는 그 뒤에 배치하는 기준 슬라이드가 다시 작성되거나 이동 또는 삭제되었습니다.',
  'approval.slides.layoutRemoved':
    '이 요청은 더 이상 없는 슬라이드 레이아웃을 씁니다. 승인해도 실행할 수 없습니다. 에이전트에게 HTML 슬라이드로 다시 요청하도록 하세요.',
}
