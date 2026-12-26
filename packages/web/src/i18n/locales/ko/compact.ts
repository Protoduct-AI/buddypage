import type { compactJa } from '../ja/compact'

export const compactKo: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': '압축',
  'compact.hint': '편집 기록을 버리고 현재 내용만 남깁니다. 이전 내용은 버전에 남아 있습니다.',
  'compact.busy': '압축하는 중…',
  'compact.done': '압축했습니다. 현재 내용은 바뀌지 않았습니다.',
  'compact.tooSoon': '방금 압축했습니다. 잠시 기다린 후 다시 시도해 주세요.',
  'compact.nothing': '아직 아무것도 없습니다.',
  'compact.failed': '압축할 수 없습니다. 변경된 내용은 없습니다.',
  'compact.rebased.title': '일부 변경 사항을 다시 적용할 수 없습니다',
  'compact.rebased.body':
    '압축하는 동안 내 변경 사항 {count}개(행과 열의 삽입·삭제, 없어진 위치에 쓰기 등)를 다시 적용할 수 없었습니다. 필요하면 다시 작업하세요.',
  'compact.dismiss': '닫기',
  'compact.slides.near': '이 슬라이드의 편집 기록이 커지고 있습니다. 현재 내용만 남기려면 압축하세요.',
  'compact.slides.full': '이 슬라이드의 편집 기록이 가득 찼습니다. 계속하려면 압축하거나 사본을 만드세요.',
}
