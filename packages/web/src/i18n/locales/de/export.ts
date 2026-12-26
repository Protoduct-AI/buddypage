import type { exportJa } from '../ja/export'

export const exportDe: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': 'Exportieren',
  'export.markdown': 'Als Markdown exportieren',
  'export.word': 'Als Word exportieren',
  'export.pdf': 'Als PDF drucken',
  'export.notReady': 'Sie können exportieren, sobald das Dokument geladen ist',
  'export.working': 'Wird exportiert …',
  'export.done': 'Exportiert: {file}',
  'export.failed': 'Export nicht möglich. Bitte versuchen Sie es erneut.',
  'export.imagesSkipped':
    '{count, plural, one {# Bild konnte nicht eingefügt werden (nicht lesbar oder zu groß). Stattdessen wurde seine Beschreibung geschrieben.} other {# Bilder konnten nicht eingefügt werden (nicht lesbar oder zu groß). Stattdessen wurden ihre Beschreibungen geschrieben.}}',
  'export.imageMissing': '(Bild: {alt})',
  'export.imageMissingNoAlt': '(Bild)',
  'export.untitled': 'Unbenanntes Dokument',
}
