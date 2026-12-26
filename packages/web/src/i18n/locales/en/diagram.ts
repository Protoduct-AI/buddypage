import type { diagramJa } from '../ja/diagram'

export const diagramEn: Record<keyof typeof diagramJa, string> = {
  'diagram.kind.mermaid': 'Diagram',
  'diagram.kind.chart': 'Chart',
  'diagram.loading': 'Drawing the diagram…',
  'diagram.showSource': 'Show source',
  'diagram.hideSource': 'Hide source',
  'diagram.retry': 'Draw again',
  'diagram.empty': 'Write the diagram source in the box below and it is drawn here.',
  'diagram.off': 'This deployment has no place to draw diagrams (content origin), so the source is shown as text.',
  'diagram.failed': 'Could not draw the diagram: {reason}',
  'diagram.timeout': 'Drawing took too long and was stopped. Shorten the source or draw again.',
  'diagram.moved': 'The diagram frame tried to move to another place, so it was stopped.',
  'diagram.noPicture': 'No picture came back.',
  'diagram.unknown': 'Unknown reason.',
  'diagram.alt.mermaid': 'Diagram ({type})',
  'diagram.chart.bar': 'Bar chart',
  'diagram.chart.line': 'Line chart',
  'diagram.chart.pie': 'Pie chart',
  'diagram.chart.noValue': '(no value)',
  'diagram.chart.skipped':
    'Skipped {count, plural, one {# cell that is not a number} other {# cells that are not numbers}}.',
  'diagram.chart.dropped':
    '{count, plural, one {# row or column beyond the limit (100 rows, 8 series) is not drawn.} other {# rows or columns beyond the limit (100 rows, 8 series) are not drawn.}}',
  'diagram.chart.empty':
    'There is no table. Put headers on the first line and "item | number | number…" from the second.',
  'diagram.chart.no_numbers': 'There are no numbers to draw. Put numbers from the second column on.',
  'diagram.chart.too_large': 'The source is too long (100,000 characters at most).',
  'diagram.chart.unknown_type': 'Use bar, line or pie as the type.',
}
