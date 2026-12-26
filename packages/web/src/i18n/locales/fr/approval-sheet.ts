import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetFr: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': 'Feuille',
  'approval.title.sheetEdit': 'Un agent souhaite modifier une feuille partagée publiquement',
  'approval.sheet.lead':
    'Cette feuille est partagée par un lien public. Si vous approuvez, les personnes disposant du lien verront aussi la feuille modifiée.',
  'approval.sheet.binding':
    'Si une cellule qu’elle écrit, les lignes ou colonnes d’un onglet qu’elle utilise, ou un onglet qu’elle renomme ou supprime change, ou si le partage ou le titre change avant votre approbation, cette demande ne peut plus être utilisée.',
  'approval.sheet.create': 'Tout ce qui suit est placé dans la feuille vide.',
  'approval.sheet.summary':
    'Cellules {cells} · formats {formats} · lignes +{rowsIn}/−{rowsOut} · colonnes +{colsIn}/−{colsOut} · onglets +{sheetsIn}/renommés {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'Ce qui change ({n})',
  'approval.sheet.row': 'Modification {n}',
  'approval.sheet.none': 'Rien ne change.',
  'approval.sheet.what.value': 'Contenu de la cellule',
  'approval.sheet.what.format': 'Format de nombre',
  'approval.sheet.what.style': 'Style de cellule',
  'approval.sheet.what.column_width': 'Largeur de colonne',
  'approval.sheet.noStyle': 'Aucun style',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Styles {styles} · largeurs de colonne {widths}',
  'approval.sheet.what.insert_rows': 'Insérer des lignes',
  'approval.sheet.what.delete_rows': 'Supprimer des lignes',
  'approval.sheet.what.insert_columns': 'Insérer des colonnes',
  'approval.sheet.what.delete_columns': 'Supprimer des colonnes',
  'approval.sheet.what.add_sheet': 'Ajouter un onglet',
  'approval.sheet.what.rename_sheet': 'Renommer un onglet',
  'approval.sheet.what.delete_sheet': 'Supprimer un onglet',
  'approval.sheet.what.clear_marks': 'Retirer les marques « calcul impossible »',
  'approval.sheet.lost': '{n} cellules avec du contenu sont supprimées avec.',
  'approval.sheet.marks': '{n} marques',
  'approval.sheet.empty': '(vide)',
  'approval.sheet.general': 'Standard',
  'approval.state.approved.bodySheet': 'La feuille a été modifiée.',
  'approval.state.notCarriedOut.bodySheet':
    'L’approbation a été reçue, mais nous n’avons pas pu confirmer que la modification a été effectuée. Ouvrez la feuille pour vérifier et, si elle n’a pas changé, demandez à l’agent de refaire la demande.',
  'approval.invalid.content_changed_sheet':
    'Après la demande, une cellule qu’elle écrit, les lignes ou colonnes d’un onglet qu’elle utilise, ou un onglet qu’elle renomme ou supprime a été modifié.',
}
