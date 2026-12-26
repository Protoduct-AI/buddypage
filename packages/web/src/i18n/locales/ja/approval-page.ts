// 承認の画面の、ページの書き込みの言葉（TP-3）。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
// キーは `approval.page.` か、承認の画面の種類ごとの言葉（`approval.kind.page` など）。

export const approvalPageJa = {
  'approval.kind.page': 'ページ',
  'approval.title.pageEdit': 'エージェントが、公開中のページを書き換えようとしています',
  'approval.page.lead':
    'このページは公開リンクで共有されています。承認すると、リンクを知っている人にも、変えた後のページが見え、そのコードが動きます。',
  'approval.page.binding':
    '承認する前に、共有・題が変わると、この頼みは使えなくなります。置き換える前の文字が、ちょうど1か所に無くなったときも、実行しません。',
  'approval.page.bindingVersion':
    '承認する前に、ページのソースや形が1字でも変わるか、共有・題が変わると、この頼みは使えなくなります。',
  'approval.page.create': '空のページに、下の形とソースを入れます。',
  'approval.page.summary': '置き換え {replaced}・全部の書き換え {rewritten}・形 {format}',
  'approval.page.format': '形: {before} → {after}',
  'approval.page.details': '変わる所（{n}）',
  'approval.page.hunk': '{n} か所目',
  'approval.page.line': '{line} 行目から',
  'approval.page.removed': '消える文字',
  'approval.page.added': '入る文字',
  'approval.page.context': '前後（変わらない）',
  'approval.page.clipped': '…（長いので省きました）',
  'approval.page.empty': '（なし）',
  'approval.page.coarse':
    'この所は大きいので、変わった字を絞れていません。消える文字と入る文字に、変わっていない字が混ざっています。',
  'approval.page.spaces':
    '空白だけの違いと行末の空白は、空白を「·」、タブを「→」、改行を「↵」、ほかの空白（全角の空白など）を ⟦U+3000⟧ の形で見せています。',
  'approval.page.none': 'ソースは変わりません。',
  'approval.page.code':
    'ソースは文字のまま見せています。ここでは動かしません。承認すると、ページを開いた人の画面の、隔てた枠の中で動きます。',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid の図',
  'approval.state.approved.bodyPage': 'ページを変えました。',
  'approval.state.notCarriedOut.bodyPage':
    '承認は受け付けましたが、変更が入ったかを確かめられませんでした。ページを開いて確かめ、変わっていなければ、エージェントに頼み直してもらってください。',
  'approval.invalid.content_changed_page':
    '頼みの後で、ページが書き換えられ、頼んだとおりには当てられなくなりました（置き換える前の文字が無くなった・2か所以上になった、またはソースや形が変わった）。',
} as const
