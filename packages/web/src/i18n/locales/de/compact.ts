import type { compactJa } from '../ja/compact'

export const compactDe: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': 'Komprimieren',
  'compact.hint':
    'Verwirft den Bearbeitungsverlauf und behält nur den aktuellen Inhalt. Der frühere Inhalt bleibt unter „Versionen“ erhalten.',
  'compact.busy': 'Wird komprimiert …',
  'compact.done': 'Komprimiert. Der aktuelle Inhalt ist unverändert.',
  'compact.tooSoon': 'Dies wurde gerade erst komprimiert. Warten Sie kurz und versuchen Sie es dann erneut.',
  'compact.nothing': 'Hier ist noch nichts vorhanden.',
  'compact.failed': 'Komprimieren nicht möglich. Es wurde nichts geändert.',
  'compact.rebased.title': 'Einige Änderungen konnten nicht erneut angewendet werden',
  'compact.rebased.body':
    'Während des Komprimierens konnten {count} Ihrer Änderungen (Einfügen oder Löschen von Zeilen und Spalten, Schreiben an nicht mehr vorhandene Stellen usw.) nicht erneut angewendet werden. Nehmen Sie sie bei Bedarf noch einmal vor.',
  'compact.dismiss': 'Schließen',
  'compact.slides.near':
    'Der Bearbeitungsverlauf dieser Folien wird groß. Komprimieren Sie, um nur den aktuellen Inhalt zu behalten.',
  'compact.slides.full':
    'Der Bearbeitungsverlauf dieser Folien ist voll. Komprimieren Sie oder erstellen Sie eine Kopie, um weiterzuarbeiten.',
}
