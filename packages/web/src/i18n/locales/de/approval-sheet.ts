import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetDe: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': 'Tabelle',
  'approval.title.sheetEdit': 'Ein Agent möchte eine öffentlich geteilte Tabelle ändern',
  'approval.sheet.lead':
    'Diese Tabelle ist über einen öffentlichen Link geteilt. Wenn Sie genehmigen, sehen Personen mit dem Link ebenfalls die geänderte Tabelle.',
  'approval.sheet.binding':
    'Wenn sich eine Zelle, die beschrieben wird, die Zeilen oder Spalten eines verwendeten Blatts oder ein Blatt, das umbenannt oder gelöscht wird, ändert oder sich das Teilen oder der Titel ändert, bevor Sie genehmigen, kann diese Anfrage nicht mehr verwendet werden.',
  'approval.sheet.create': 'Alles unten wird in die leere Tabelle eingefügt.',
  'approval.sheet.summary':
    'Zellen {cells} · Formate {formats} · Zeilen +{rowsIn}/−{rowsOut} · Spalten +{colsIn}/−{colsOut} · Blätter +{sheetsIn}/umbenannt {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'Was sich ändert ({n})',
  'approval.sheet.row': 'Änderung {n}',
  'approval.sheet.none': 'Nichts ändert sich.',
  'approval.sheet.what.value': 'Zellinhalt',
  'approval.sheet.what.format': 'Zahlenformat',
  'approval.sheet.what.style': 'Zellformatierung',
  'approval.sheet.what.column_width': 'Spaltenbreite',
  'approval.sheet.noStyle': 'Keine Formatierung',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Formatierungen {styles} · Spaltenbreiten {widths}',
  'approval.sheet.what.insert_rows': 'Zeilen einfügen',
  'approval.sheet.what.delete_rows': 'Zeilen löschen',
  'approval.sheet.what.insert_columns': 'Spalten einfügen',
  'approval.sheet.what.delete_columns': 'Spalten löschen',
  'approval.sheet.what.add_sheet': 'Blatt hinzufügen',
  'approval.sheet.what.rename_sheet': 'Blatt umbenennen',
  'approval.sheet.what.delete_sheet': 'Blatt löschen',
  'approval.sheet.what.clear_marks': 'Markierungen „nicht berechenbar“ entfernen',
  'approval.sheet.lost': '{n} Zellen mit Inhalt werden dabei gelöscht.',
  'approval.sheet.marks': '{n} Markierungen',
  'approval.sheet.empty': '(leer)',
  'approval.sheet.general': 'Standard',
  'approval.state.approved.bodySheet': 'Die Tabelle wurde geändert.',
  'approval.state.notCarriedOut.bodySheet':
    'Die Genehmigung ist eingegangen, aber wir konnten nicht bestätigen, dass die Änderung vorgenommen wurde. Öffnen Sie die Tabelle zur Kontrolle, und falls sie sich nicht geändert hat, bitten Sie den Agenten, die Anfrage erneut zu stellen.',
  'approval.invalid.content_changed_sheet':
    'Nach der Anfrage wurde eine Zelle, die beschrieben wird, die Zeilen oder Spalten eines verwendeten Blatts oder ein Blatt, das umbenannt oder gelöscht wird, geändert.',
}
