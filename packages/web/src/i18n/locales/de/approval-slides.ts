import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesDe: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': 'Folien',
  'approval.title.slidesEdit': 'Ein Agent möchte öffentlich geteilte Folien ändern',
  'approval.slides.lead':
    'Diese Folien sind über einen öffentlichen Link geteilt. Wenn Sie genehmigen, sehen Personen mit dem Link ebenfalls die geänderten Folien.',
  'approval.slides.binding':
    'Wenn sich eine genannte Folie oder ein genannter Platzhalter oder eine Folie, hinter der etwas eingefügt wird, ändert oder gelöscht wird, oder sich das Teilen oder der Titel ändert, bevor Sie genehmigen, kann diese Anfrage nicht mehr verwendet werden.',
  'approval.slides.create': 'Alle Folien unten werden in die leeren Folien eingefügt.',
  'approval.slides.summary': 'Hinzufügen {added} · ändern {edited} · umordnen {moved} · löschen {deleted}',
  'approval.slides.details': 'Folien, die sich ändern ({n})',
  'approval.slides.row': 'Folienänderung {n}',
  'approval.slides.number': 'Folie {n}',
  'approval.slides.none': 'Keine Folienänderungen.',
  'approval.slides.change.add': 'Hinzufügen',
  'approval.slides.change.edit': 'Ändern',
  'approval.slides.change.move': 'Umordnen',
  'approval.slides.change.delete': 'Löschen',
  'approval.slides.layoutChange': 'Layout: {before} → {after}',
  'approval.slides.moved': 'Ihre Position in der Reihenfolge ändert sich.',
  'approval.slides.empty': '(leer)',
  'approval.slides.hiddenSlot':
    'Ausgeblendeter Platzhalter (dieses Layout zeigt ihn nicht an, aber sein Inhalt bleibt erhalten und erscheint, wenn sich das Layout ändert)',
  'approval.slides.slot.title': 'Titel',
  'approval.slides.slot.subtitle': 'Untertitel',
  'approval.slides.slot.body': 'Textkörper',
  'approval.slides.slot.body2': 'Textkörper (rechts)',
  'approval.slides.slot.image': 'Bild',
  'approval.slides.slot.notes': 'Sprechernotizen',
  'approval.slides.chapter': 'Kapitel',
  'approval.slides.layout.title': 'Titel',
  'approval.slides.layout.section': 'Abschnitt',
  'approval.slides.layout.content': 'Titel und Textkörper',
  'approval.slides.layout.two_column': 'Zwei Spalten',
  'approval.slides.layout.image_left': 'Bild links',
  'approval.slides.layout.image_right': 'Bild rechts',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'HTML-Quelltext (was sich ändert)',
  'approval.slides.deck': 'Gesamte Präsentation (Design und gemeinsames CSS)',
  'approval.slides.css': 'Gemeinsames CSS (was sich ändert)',
  'approval.slides.themeDefault': '(Standard)',
  'approval.slides.theme.colors': 'Farben',
  'approval.slides.theme.fonts': 'Schriftarten',
  'approval.slides.theme.space': 'Abstände',
  'approval.slides.theme.radius': 'Eckenrundung',
  'approval.state.approved.bodySlides': 'Die Folien wurden geändert.',
  'approval.state.notCarriedOut.bodySlides':
    'Die Genehmigung ist eingegangen, aber wir konnten nicht bestätigen, dass die Änderung vorgenommen wurde. Öffnen Sie die Folien zur Kontrolle, und falls sie sich nicht geändert haben, bitten Sie den Agenten, die Anfrage erneut zu stellen.',
  'approval.invalid.content_changed_slides':
    'Nach der Anfrage wurde eine genannte Folie oder ein genannter Platzhalter oder eine Folie, hinter der etwas eingefügt wird, neu geschrieben, verschoben oder gelöscht.',
  'approval.slides.layoutRemoved':
    'Diese Anfrage schreibt Folienlayouts, die es nicht mehr gibt. Auch nach der Genehmigung kann sie nicht ausgeführt werden. Bitten Sie den Agenten, die Anfrage mit HTML-Folien erneut zu stellen.',
}
