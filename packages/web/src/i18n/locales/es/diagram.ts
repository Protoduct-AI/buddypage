import type { diagramJa } from '../ja/diagram'

export const diagramEs: Partial<Record<keyof typeof diagramJa, string>> = {
  'diagram.kind.mermaid': 'Diagrama',
  'diagram.kind.chart': 'Gráfico',
  'diagram.loading': 'Dibujando el diagrama…',
  'diagram.showSource': 'Mostrar el código',
  'diagram.hideSource': 'Ocultar el código',
  'diagram.retry': 'Volver a dibujar',
  'diagram.empty': 'Escriba el código del diagrama en el cuadro de abajo y se dibujará aquí.',
  'diagram.off':
    'Esta instalación no tiene un lugar para dibujar diagramas (origen de contenido), así que el código se muestra como texto.',
  'diagram.failed': 'No se pudo dibujar el diagrama: {reason}',
  'diagram.timeout': 'El dibujo tardó demasiado y se detuvo. Acorte el código o vuelva a dibujarlo.',
  'diagram.moved': 'El marco del diagrama intentó ir a otro lugar, así que se detuvo.',
  'diagram.noPicture': 'No se recibió ninguna imagen.',
  'diagram.unknown': 'Motivo desconocido.',
  'diagram.alt.mermaid': 'Diagrama ({type})',
  'diagram.chart.bar': 'Gráfico de barras',
  'diagram.chart.line': 'Gráfico de líneas',
  'diagram.chart.pie': 'Gráfico circular',
  'diagram.chart.noValue': '(sin valor)',
  'diagram.chart.skipped':
    '{count, plural, one {Se omitió # celda que no es un número.} other {Se omitieron # celdas que no son números.}}',
  'diagram.chart.dropped':
    '{count, plural, one {No se dibuja # fila o columna que supera el límite (100 filas, 8 series).} other {No se dibujan # filas o columnas que superan el límite (100 filas, 8 series).}}',
  'diagram.chart.empty':
    'No hay tabla. Ponga los encabezados en la primera línea y “elemento | número | número…” desde la segunda.',
  'diagram.chart.no_numbers': 'No hay números para dibujar. Ponga números a partir de la segunda columna.',
  'diagram.chart.too_large': 'El código es demasiado largo (100 000 caracteres como máximo).',
  'diagram.chart.unknown_type': 'Use bar, line o pie como tipo.',
}
