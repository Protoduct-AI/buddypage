import type { exportJa } from '../ja/export'

export const exportEs: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': 'Exportar',
  'export.markdown': 'Exportar como Markdown',
  'export.word': 'Exportar como Word',
  'export.pdf': 'Imprimir en PDF',
  'export.notReady': 'Puede exportar cuando el documento termine de cargarse',
  'export.working': 'Exportando…',
  'export.done': 'Exportado: {file}',
  'export.failed': 'No se pudo exportar. Inténtelo de nuevo.',
  'export.imagesSkipped':
    '{count, plural, one {No se pudo incluir # imagen (no se pudo leer o es demasiado grande). En su lugar se escribió su descripción.} other {No se pudieron incluir # imágenes (no se pudieron leer o son demasiado grandes). En su lugar se escribieron sus descripciones.}}',
  'export.imageMissing': '(Imagen: {alt})',
  'export.imageMissingNoAlt': '(Imagen)',
  'export.untitled': 'Documento sin título',
}
