import type { boardJa } from '../ja/board'

export const boardDe: Partial<Record<keyof typeof boardJa, string>> = {
  'board.canvas.loading': 'Whiteboard wird vorbereitet…',
  'board.canvas.failed': 'Das Whiteboard konnte nicht geladen werden.',
  'board.canvas.retry': 'Erneut laden',
  'board.notice.unsupported':
    'Einbettungen und Bilder sind auf einem Whiteboard noch nicht möglich. Sie wurden entfernt.',
  'board.notice.invalid':
    'Eine Änderung konnte nicht gespeichert werden (zum Beispiel, weil sie zu groß war), daher wurde sie rückgängig gemacht.',
  'board.notice.linkRemoved': 'Links außer http, https und mailto wurden entfernt.',
  'board.unsent.title': 'Einige Änderungen wurden nicht gespeichert',
  'board.unsent.body':
    '{count, plural, one {# Änderung ist nicht im Raum angekommen, daher wurde das Whiteboard auf den Stand des Raums zurückgesetzt. Enthaltene Wörter sind unten aufbewahrt.} other {# Änderungen sind nicht im Raum angekommen, daher wurde das Whiteboard auf den Stand des Raums zurückgesetzt. Enthaltene Wörter sind unten aufbewahrt.}}',
  'board.unsent.label': 'Nicht gespeicherte Wörter',
  'board.unsent.dismiss': 'Schließen',
  'board.public.label': 'Whiteboard (nur Lesen)',
  'board.toolbar.label': 'Whiteboard-Werkzeuge',
  'board.toolbar.hint':
    'Wechseln Sie mit den Pfeiltasten links und rechts zwischen Werkzeugen. Esc führt zurück zum Whiteboard.',
  'board.tool.selection': 'Auswählen',
  'board.tool.hand': 'Hand (Whiteboard verschieben)',
  'board.tool.text': 'Text',
  'board.tool.frame': 'Rahmen (Abschnitt)',
  'board.tool.note': 'Haftnotiz',
  'board.tool.freedraw': 'Stift',
  'board.tool.shape': 'Form ({shape})',
  'board.tool.shapeMenu': 'Form wählen',
  'board.tool.arrow': 'Pfeil',
  'board.shape.rectangle': 'Rechteck',
  'board.shape.ellipse': 'Ellipse',
  'board.shape.diamond': 'Raute',
  'board.empty.title': 'Dieses Whiteboard ist leer',
  'board.empty.body':
    'Wählen Sie in der Leiste unten eine Haftnotiz oder Form und klicken Sie dann auf die gewünschte Stelle. Ein Agent kann hier auch Dinge für Sie anordnen.',
  'board.agent.writing': '{name} schreibt',
  'board.agent.done': 'Fertig',
  'board.agent.doneLong': '{name} hat das Schreiben beendet',
  'board.agent.unnamed': 'Agent',
  'board.capacity.nearTitle': 'Dieses Whiteboard ist fast voll',
  'board.capacity.nearBody':
    'Sein Bearbeitungsverlauf hat 80 % des Limits erreicht. Komprimieren Sie es, um nur den aktuellen Stand zu behalten und weiterzuzeichnen (es wird auch automatisch komprimiert, wenn niemand zeichnet).',
  'board.capacity.fullTitle': 'Dieses Whiteboard ist voll',
  'board.capacity.fullBody':
    'Es kann nichts mehr hineingeschrieben werden. Komprimieren oder duplizieren Sie es, um vom aktuellen Stand aus weiterzuzeichnen.',
  'board.capacity.duplicate': 'Duplizieren und fortfahren',
  'board.capacity.dismiss': 'Schließen',
  'board.capacity.failed':
    'Das Whiteboard konnte nicht dupliziert werden. Warten Sie einen Moment und versuchen Sie es erneut.',
  'board.comments.add': 'Kommentar hinzufügen',
  'board.comments.addHint':
    'Am ausgewählten Element; ohne Auswahl dort, wo Sie klicken (per Tastatur in der Mitte der Ansicht). Ctrl/⌘+Alt+M',
  'board.comments.pick':
    'Klicken Sie auf das Element oder die Stelle, die Sie kommentieren möchten. Drücken Sie Esc zum Abbrechen.',
  'board.comments.pin': '{count, plural, one {# Kommentar} other {# Kommentare}}: {author} „{text}“',
  'board.comments.pinNoText': '{count, plural, one {# Kommentar} other {# Kommentare}}',
}
