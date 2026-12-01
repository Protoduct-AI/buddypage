// 承認の画面の、シートの書き込みの言葉（TS-3）。ja.ts・en.ts が、この2つを広げて読み込む。
// キーは `approval.sheet.` か、承認の画面の種類ごとの言葉（`approval.kind.sheet` など）。

export const approvalSheetJa = {
  'approval.kind.sheet': 'シート',
  'approval.title.sheetEdit': 'エージェントが、公開中のシートを書き換えようとしています',
  'approval.sheet.lead':
    'このシートは公開リンクで共有されています。承認すると、リンクを知っている人にも、変えた後のシートが見えます。',
  'approval.sheet.binding':
    '承認する前に、書き換えるセルや、使うシートの行・列の並び、名前を変える・消すシートが変わるか、共有・題が変わると、この頼みは使えなくなります。',
  'approval.sheet.create': '空のシートに、下の中身を全部置きます。',
  'approval.sheet.summary':
    'セル {cells}・形 {formats}・行 +{rowsIn}/−{rowsOut}・列 +{colsIn}/−{colsOut}・シート +{sheetsIn}/名前 {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': '変わる所（{n}）',
  'approval.sheet.row': '{n} 番めの変化',
  'approval.sheet.none': '変わる所はありません。',
  'approval.sheet.what.value': 'セルの中身',
  'approval.sheet.what.format': '数の形',
  'approval.sheet.what.style': 'セルの書式',
  'approval.sheet.what.column_width': '列の幅',
  'approval.sheet.noStyle': '書式なし',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': '書式 {styles}・列の幅 {widths}',
  'approval.sheet.what.insert_rows': '行を入れる',
  'approval.sheet.what.delete_rows': '行を消す',
  'approval.sheet.what.insert_columns': '列を入れる',
  'approval.sheet.what.delete_columns': '列を消す',
  'approval.sheet.what.add_sheet': 'シートを足す',
  'approval.sheet.what.rename_sheet': 'シートの名前を変える',
  'approval.sheet.what.delete_sheet': 'シートを消す',
  'approval.sheet.what.clear_marks': '「計算できない式」の印を外す',
  'approval.sheet.lost': '中身のあるセル {n} 個も一緒に消えます。',
  'approval.sheet.marks': '{n} 個',
  'approval.sheet.empty': '（空）',
  'approval.sheet.general': '標準',
  'approval.state.approved.bodySheet': 'シートを変えました。',
  'approval.state.notCarriedOut.bodySheet':
    '承認は受け付けましたが、変更が入ったかを確かめられませんでした。シートを開いて確かめ、変わっていなければ、エージェントに頼み直してもらってください。',
  'approval.invalid.content_changed_sheet':
    '頼みの後で、書き換えるセルや、使うシートの行・列の並び、名前を変える・消すシートが変わりました。',
} as const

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
