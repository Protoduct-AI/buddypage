// 承認の画面の、シートの書き込みの言葉（TS-3）。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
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
