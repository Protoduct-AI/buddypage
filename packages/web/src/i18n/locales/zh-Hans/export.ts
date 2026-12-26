import type { exportJa } from '../ja/export'

export const exportZhHans: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': '导出',
  'export.markdown': '导出为 Markdown',
  'export.word': '导出为 Word',
  'export.pdf': '打印为 PDF',
  'export.notReady': '文档加载完成后即可导出',
  'export.working': '正在导出…',
  'export.done': '已导出：{file}',
  'export.failed': '无法导出。请重试。',
  'export.imagesSkipped': '有 {count} 张图片无法包含（无法读取或过大）。已改为写入其说明文字。',
  'export.imageMissing': '（图片：{alt}）',
  'export.imageMissingNoAlt': '（图片）',
  'export.untitled': '无标题文档',
}
