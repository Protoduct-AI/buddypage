// 承認の画面の、ページの書き込みの言葉（TP-3）。ja.ts・en.ts が、この2つを広げて読み込む。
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

export const approvalPageEn: Record<keyof typeof approvalPageJa, string> = {
  'approval.kind.page': 'Page',
  'approval.title.pageEdit': 'An agent wants to change a publicly shared page',
  'approval.page.lead':
    'This page is shared through a public link. If you approve, people with the link will see the changed page, and its code will run for them.',
  'approval.page.binding':
    'If the sharing or title changes before you approve, this request can no longer be used. It is also not carried out if a text it replaces is no longer in exactly one place.',
  'approval.page.bindingVersion':
    'If the page source or format changes at all, or the sharing or title changes, before you approve, this request can no longer be used.',
  'approval.page.create': 'The format and source below are put into the empty page.',
  'approval.page.summary': 'Replace {replaced} · rewrite {rewritten} · format {format}',
  'approval.page.format': 'Format: {before} → {after}',
  'approval.page.details': 'Changed places ({n})',
  'approval.page.hunk': 'Place {n}',
  'approval.page.line': 'From line {line}',
  'approval.page.removed': 'Removed text',
  'approval.page.added': 'Added text',
  'approval.page.context': 'Around it (unchanged)',
  'approval.page.clipped': '… (shortened)',
  'approval.page.empty': '(none)',
  'approval.page.coarse':
    'This place is too large to narrow down: the removed and added text also contain unchanged text.',
  'approval.page.spaces':
    'Changes that are only spaces, and spaces at line ends, are shown with "·" for a space, "→" for a tab, "↵" for a line break, and other spaces (such as no-break spaces) in the ⟦U+00A0⟧ form.',
  'approval.page.none': 'The source does not change.',
  'approval.page.code':
    'The source is shown as text and is not run here. If you approve, it runs inside an isolated frame on the screens of people who open the page.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid diagram',
  'approval.state.approved.bodyPage': 'The page was changed.',
  'approval.state.notCarriedOut.bodyPage':
    'The approval was received, but we could not confirm the change was made. Open the page to check; if it did not change, ask the agent to request it again.',
  'approval.invalid.content_changed_page':
    'The page was changed after the request, so the change can no longer be applied as asked (a text to replace is gone or is now in more than one place, or the source or format changed).',
}
