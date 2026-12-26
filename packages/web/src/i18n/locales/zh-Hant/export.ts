import type { exportJa } from '../ja/export'

export const exportZhHant: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': '匯出',
  'export.markdown': '匯出為 Markdown',
  'export.word': '匯出為 Word',
  'export.pdf': '列印為 PDF',
  'export.notReady': '文件載入完成後即可匯出',
  'export.working': '正在匯出…',
  'export.done': '已匯出：{file}',
  'export.failed': '無法匯出。請重試。',
  'export.imagesSkipped': '有 {count} 張圖片無法包含（無法讀取或過大）。已改為寫入其說明文字。',
  'export.imageMissing': '（圖片：{alt}）',
  'export.imageMissingNoAlt': '（圖片）',
  'export.untitled': '無標題文件',
}
