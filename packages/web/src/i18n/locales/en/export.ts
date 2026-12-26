import type { exportJa } from '../ja/export'

export const exportEn: Record<keyof typeof exportJa, string> = {
  'export.menu': 'Export',
  'export.markdown': 'Export as Markdown',
  'export.word': 'Export as Word',
  'export.pdf': 'Print to PDF',
  'export.notReady': 'You can export once the document has loaded',
  'export.working': 'Exporting…',
  'export.done': 'Exported: {file}',
  'export.failed': 'Could not export. Please try again.',
  'export.imagesSkipped':
    '{count, plural, one {# image could not be included (could not be read, or too large). Its description was written instead.} other {# images could not be included (could not be read, or too large). Their descriptions were written instead.}}',
  'export.imageMissing': '(Image: {alt})',
  'export.imageMissingNoAlt': '(Image)',
  'export.untitled': 'Untitled document',
}
