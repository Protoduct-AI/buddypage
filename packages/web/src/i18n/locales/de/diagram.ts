import type { diagramJa } from '../ja/diagram'

export const diagramDe: Partial<Record<keyof typeof diagramJa, string>> = {
  'diagram.kind.mermaid': 'Diagramm',
  'diagram.kind.chart': 'Grafik',
  'diagram.loading': 'Diagramm wird gezeichnet…',
  'diagram.showSource': 'Quelltext anzeigen',
  'diagram.hideSource': 'Quelltext ausblenden',
  'diagram.retry': 'Erneut zeichnen',
  'diagram.empty': 'Schreiben Sie den Diagramm-Quelltext in das Feld unten, dann wird er hier gezeichnet.',
  'diagram.off':
    'Diese Installation hat keinen Ort zum Zeichnen von Diagrammen (Content-Origin), daher wird der Quelltext als Text angezeigt.',
  'diagram.failed': 'Das Diagramm konnte nicht gezeichnet werden: {reason}',
  'diagram.timeout':
    'Das Zeichnen hat zu lange gedauert und wurde abgebrochen. Kürzen Sie den Quelltext oder zeichnen Sie erneut.',
  'diagram.moved': 'Der Diagrammrahmen wollte an einen anderen Ort wechseln und wurde daher gestoppt.',
  'diagram.noPicture': 'Es kam kein Bild zurück.',
  'diagram.unknown': 'Unbekannter Grund.',
  'diagram.alt.mermaid': 'Diagramm ({type})',
  'diagram.chart.bar': 'Balkendiagramm',
  'diagram.chart.line': 'Liniendiagramm',
  'diagram.chart.pie': 'Kreisdiagramm',
  'diagram.chart.noValue': '(kein Wert)',
  'diagram.chart.skipped': '{count, plural, one {# Zelle ohne Zahl} other {# Zellen ohne Zahl}} übersprungen.',
  'diagram.chart.dropped':
    '{count, plural, one {# Zeile oder Spalte über dem Limit (100 Zeilen, 8 Reihen) wird nicht gezeichnet.} other {# Zeilen oder Spalten über dem Limit (100 Zeilen, 8 Reihen) werden nicht gezeichnet.}}',
  'diagram.chart.empty':
    'Es gibt keine Tabelle. Setzen Sie Überschriften in die erste Zeile und ab der zweiten „Eintrag | Zahl | Zahl…“.',
  'diagram.chart.no_numbers': 'Es gibt keine Zahlen zum Zeichnen. Setzen Sie Zahlen ab der zweiten Spalte.',
  'diagram.chart.too_large': 'Der Quelltext ist zu lang (höchstens 100.000 Zeichen).',
  'diagram.chart.unknown_type': 'Verwenden Sie bar, line oder pie als Typ.',
}
