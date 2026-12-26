import type { diagramJa } from '../ja/diagram'

export const diagramPtBr: Partial<Record<keyof typeof diagramJa, string>> = {
  'diagram.kind.mermaid': 'Diagrama',
  'diagram.kind.chart': 'Gráfico',
  'diagram.loading': 'Desenhando o diagrama…',
  'diagram.showSource': 'Mostrar o código',
  'diagram.hideSource': 'Ocultar o código',
  'diagram.retry': 'Desenhar novamente',
  'diagram.empty': 'Escreva o código do diagrama na caixa abaixo e ele será desenhado aqui.',
  'diagram.off':
    'Esta instalação não tem um lugar para desenhar diagramas (origem do conteúdo), então o código é mostrado como texto.',
  'diagram.failed': 'Não foi possível desenhar o diagrama: {reason}',
  'diagram.timeout': 'O desenho demorou demais e foi interrompido. Encurte o código ou desenhe novamente.',
  'diagram.moved': 'O quadro do diagrama tentou ir para outro lugar, então foi interrompido.',
  'diagram.noPicture': 'Nenhuma imagem foi retornada.',
  'diagram.unknown': 'Motivo desconhecido.',
  'diagram.alt.mermaid': 'Diagrama ({type})',
  'diagram.chart.bar': 'Gráfico de barras',
  'diagram.chart.line': 'Gráfico de linhas',
  'diagram.chart.pie': 'Gráfico de pizza',
  'diagram.chart.noValue': '(sem valor)',
  'diagram.chart.skipped':
    '{count, plural, one {# célula que não é um número foi ignorada} other {# células que não são números foram ignoradas}}.',
  'diagram.chart.dropped':
    '{count, plural, one {# linha ou coluna além do limite (100 linhas, 8 séries) não é desenhada.} other {# linhas ou colunas além do limite (100 linhas, 8 séries) não são desenhadas.}}',
  'diagram.chart.empty':
    'Não há tabela. Coloque os cabeçalhos na primeira linha e “item | número | número…” a partir da segunda.',
  'diagram.chart.no_numbers': 'Não há números para desenhar. Coloque números a partir da segunda coluna.',
  'diagram.chart.too_large': 'O código é longo demais (no máximo 100,000 caracteres).',
  'diagram.chart.unknown_type': 'Use bar, line ou pie como tipo.',
}
