import type { exportJa } from '../ja/export'

export const exportKo: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': '내보내기',
  'export.markdown': 'Markdown으로 내보내기',
  'export.word': 'Word로 내보내기',
  'export.pdf': 'PDF로 인쇄',
  'export.notReady': '문서를 불러온 후에 내보낼 수 있습니다',
  'export.working': '내보내는 중…',
  'export.done': '내보냈습니다: {file}',
  'export.failed': '내보낼 수 없습니다. 다시 시도해 주세요.',
  'export.imagesSkipped':
    '이미지 {count}개를 포함할 수 없었습니다(읽을 수 없거나 너무 큼). 대신 이미지 설명을 적었습니다.',
  'export.imageMissing': '(이미지: {alt})',
  'export.imageMissingNoAlt': '(이미지)',
  'export.untitled': '제목 없는 문서',
}
