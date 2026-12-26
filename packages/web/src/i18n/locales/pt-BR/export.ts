import type { exportJa } from '../ja/export'

export const exportPtBr: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': 'Exportar',
  'export.markdown': 'Exportar como Markdown',
  'export.word': 'Exportar como Word',
  'export.pdf': 'Imprimir em PDF',
  'export.notReady': 'Você poderá exportar quando o documento terminar de carregar',
  'export.working': 'Exportando…',
  'export.done': 'Exportado: {file}',
  'export.failed': 'Não foi possível exportar. Tente novamente.',
  'export.imagesSkipped':
    '{count, plural, one {# imagem não pôde ser incluída (não foi possível lê-la ou é grande demais). A descrição dela foi escrita no lugar.} other {# imagens não puderam ser incluídas (não foi possível lê-las ou são grandes demais). As descrições delas foram escritas no lugar.}}',
  'export.imageMissing': '(Imagem: {alt})',
  'export.imageMissingNoAlt': '(Imagem)',
  'export.untitled': 'Documento sem título',
}
