import type { exportJa } from '../ja/export'

export const exportFr: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': 'Exporter',
  'export.markdown': 'Exporter en Markdown',
  'export.word': 'Exporter en Word',
  'export.pdf': 'Imprimer en PDF',
  'export.notReady': 'Vous pourrez exporter une fois le document chargé',
  'export.working': 'Exportation…',
  'export.done': 'Exporté : {file}',
  'export.failed': 'L’exportation a échoué. Veuillez réessayer.',
  'export.imagesSkipped':
    '{count, plural, one {# image n’a pas pu être incluse (illisible ou trop volumineuse). Sa description a été écrite à la place.} other {# images n’ont pas pu être incluses (illisibles ou trop volumineuses). Leurs descriptions ont été écrites à la place.}}',
  'export.imageMissing': '(Image : {alt})',
  'export.imageMissingNoAlt': '(Image)',
  'export.untitled': 'Document sans titre',
}
