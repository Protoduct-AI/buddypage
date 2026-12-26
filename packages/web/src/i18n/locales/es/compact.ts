import type { compactJa } from '../ja/compact'

export const compactEs: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': 'Compactar',
  'compact.hint':
    'Descarta el historial de edición y conserva solo lo que hay ahora. El contenido anterior queda en Versiones.',
  'compact.busy': 'Compactando…',
  'compact.done': 'Compactado. Lo que hay ahora no cambió.',
  'compact.tooSoon': 'Esto se compactó hace un momento. Espere un poco y vuelva a intentarlo.',
  'compact.nothing': 'Aún no hay nada aquí.',
  'compact.failed': 'No se pudo compactar. No se cambió nada.',
  'compact.rebased.title': 'Algunos cambios no se pudieron volver a aplicar',
  'compact.rebased.body':
    'Mientras se compactaba, {count} de sus cambios (insertar o eliminar filas y columnas, escribir en lugares que ya no existen, etc.) no se pudieron volver a aplicar. Hágalos de nuevo si los necesita.',
  'compact.dismiss': 'Cerrar',
  'compact.slides.near':
    'El historial de edición de estas diapositivas está creciendo mucho. Compacte para conservar solo lo que hay ahora.',
  'compact.slides.full':
    'El historial de edición de estas diapositivas está lleno. Compacte o haga una copia para continuar.',
}
