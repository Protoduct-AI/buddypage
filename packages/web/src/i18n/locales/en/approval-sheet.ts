import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetEn: Record<keyof typeof approvalSheetJa, string> = {
  'approval.kind.sheet': 'Sheet',
  'approval.title.sheetEdit': 'An agent wants to change a publicly shared sheet',
  'approval.sheet.lead':
    'This sheet is shared through a public link. If you approve, people with the link will see the changed sheet too.',
  'approval.sheet.binding':
    'If a cell it writes, the rows or columns of a sheet it uses, or a sheet it renames or deletes changes, or the sharing or title changes before you approve, this request can no longer be used.',
  'approval.sheet.create': 'Everything below is placed in the empty sheet.',
  'approval.sheet.summary':
    'Cells {cells} · formats {formats} · rows +{rowsIn}/−{rowsOut} · columns +{colsIn}/−{colsOut} · sheets +{sheetsIn}/renamed {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'What changes ({n})',
  'approval.sheet.row': 'Change {n}',
  'approval.sheet.none': 'Nothing changes.',
  'approval.sheet.what.value': 'Cell content',
  'approval.sheet.what.format': 'Number format',
  'approval.sheet.what.style': 'Cell style',
  'approval.sheet.what.column_width': 'Column width',
  'approval.sheet.noStyle': 'No style',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Styles {styles} · column widths {widths}',
  'approval.sheet.what.insert_rows': 'Insert rows',
  'approval.sheet.what.delete_rows': 'Delete rows',
  'approval.sheet.what.insert_columns': 'Insert columns',
  'approval.sheet.what.delete_columns': 'Delete columns',
  'approval.sheet.what.add_sheet': 'Add a sheet',
  'approval.sheet.what.rename_sheet': 'Rename a sheet',
  'approval.sheet.what.delete_sheet': 'Delete a sheet',
  'approval.sheet.what.clear_marks': 'Remove "cannot calculate" marks',
  'approval.sheet.lost': '{n} cells with content are deleted with it.',
  'approval.sheet.marks': '{n} marks',
  'approval.sheet.empty': '(empty)',
  'approval.sheet.general': 'General',
  'approval.state.approved.bodySheet': 'The sheet was changed.',
  'approval.state.notCarriedOut.bodySheet':
    'The approval was received, but we could not confirm the change was made. Open the sheet to check, and if it did not change, ask the agent to request it again.',
  'approval.invalid.content_changed_sheet':
    'After the request, a cell it writes, the rows or columns of a sheet it uses, or a sheet it renames or deletes was changed.',
}
