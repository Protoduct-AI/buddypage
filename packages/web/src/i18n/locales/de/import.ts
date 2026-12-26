import type { importJa } from '../ja/import'

export const importDe: Partial<Record<keyof typeof importJa, string>> = {
  'import.tile': 'Importieren',
  'import.tile.desc': 'Aus Markdown oder Word',
  'import.menu': 'Aus Datei importieren…',
  'import.title': 'Aus Datei importieren',
  'import.desc': 'Erstellen Sie ein neues Dokument aus Markdown (.md) oder Word (.docx). Bis zu 5 MB.',
  'import.choose': 'Datei auswählen',
  'import.drop': 'Sie können eine Datei auch hier ablegen',
  'import.formats': 'Ein exportiertes Markdown-Paket (.zip) funktioniert auch.',
  'import.reading': 'Datei wird gelesen…',
  'import.creating': 'Dokument wird erstellt…',
  'import.images': 'Bilder werden hochgeladen ({done} / {total})…',
  'import.writing': 'Text wird geschrieben…',
  'import.done': '„{title}“ erstellt',
  'import.doneShort': 'Importiert',
  'import.droppedHead': 'Folgendes konnte nicht unverändert übernommen werden:',
  'import.open': 'Dokument öffnen',
  'import.close': 'Schließen',
  'import.again': 'Andere Datei auswählen',
  'import.untitled': 'Unbenanntes Dokument',
  'import.error.tooLarge': 'Dateien über 5 MB können nicht importiert werden.',
  'import.error.unsupported':
    'Diese Dateiart kann nicht importiert werden. Wählen Sie Markdown (.md) oder Word (.docx).',
  'import.error.broken':
    'Die Datei konnte nicht gelesen werden. Sie ist möglicherweise beschädigt oder hat ein anderes Format.',
  'import.error.tooBigUnzipped': 'Entpackt ist sie zu groß (bis zu 50 MB) und kann daher nicht importiert werden.',
  'import.error.tooManyFiles': 'Die Datei enthält zu viele Teile und kann daher nicht importiert werden.',
  'import.error.noMarkdownInZip': 'Die ZIP-Datei muss genau eine Markdown-Datei enthalten.',
  'import.error.tooLong': 'Der Text ist zu lang (bis zu 200.000 Zeichen). Importieren Sie ihn in Teilen.',
  'import.error.forbidden': 'Sie können hier keine Dokumente erstellen.',
  'import.error.rateLimited':
    'Zu viele Änderungen in kurzer Zeit. Warten Sie etwa eine Minute und versuchen Sie es dann erneut.',
  'import.error.failed': 'Import fehlgeschlagen. Bitte versuchen Sie es erneut.',
  'import.dropped.unknownPart':
    '{count, plural, one {# unbekannter Teil} other {# unbekannte Teile}} entfernt (Skripte, Einbettungen, Formulare usw.)',
  'import.dropped.unsafeLink':
    '{count, plural, one {# unsicherer Link} other {# unsichere Links}} entfernt (der Text wurde beibehalten)',
  'import.dropped.wordPart':
    'Nicht lesbar: {count, plural, one {# Word-Formatvorlage oder -Teil} other {# Word-Formatvorlagen oder -Teile}}',
  'import.dropped.block':
    '{count, plural, one {# Block} other {# Blöcke}} außerhalb der Dokumentregeln entfernt (zum Beispiel zu tief verschachtelt)',
  'import.dropped.mention': '{count, plural, one {# Erwähnung} other {# Erwähnungen}} in den Text „@“ umgewandelt',
  'import.dropped.imageExternal':
    '{count, plural, one {# Bild} other {# Bilder}} von externen Adressen nicht abgerufen; stattdessen als Links eingefügt',
  'import.dropped.imageMissing':
    '{count, plural, one {# Bild, das nicht in der Datei enthalten war,} other {# Bilder, die nicht in der Datei enthalten waren,}} ausgelassen',
  'import.dropped.imageUnsupported':
    '{count, plural, one {# Bild} other {# Bilder}} in nicht unterstützten Formaten ausgelassen (nur PNG, JPEG, GIF, WebP, AVIF)',
  'import.dropped.imageTooLarge': '{count, plural, one {# Bild} other {# Bilder}} über 10 MB ausgelassen',
  'import.dropped.imageTooMany': '{count, plural, one {# Bild} other {# Bilder}} ausgelassen: bis zu 100 pro Import',
  'import.dropped.imageFailed': 'Hochladen fehlgeschlagen: {count, plural, one {# Bild} other {# Bilder}}',
  'import.dropped.converted':
    '{count, plural, one {# nicht unterstütztes Element} other {# nicht unterstützte Elemente}} (HTML, Fußnoten usw.) in Text umgewandelt',
}
