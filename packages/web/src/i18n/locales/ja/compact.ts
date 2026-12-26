// 「軽くする」（世代替え。TC-2）の言葉。ボード・シート・スライドの画面が使う（doc/compact.tsx）。
// キーは `compact.` で始める。日本語と英語の両方に同じキーを置く（型と i18n.test.ts が見張る）。
export const compactJa = {
  'compact.button': '軽くする',
  'compact.hint': '書き換えの記録を捨てて、今の中身だけを残します。前の中身は、版の一覧に残ります。',
  'compact.busy': '軽くしています…',
  'compact.done': '軽くしました。今の中身は、そのままです。',
  'compact.tooSoon': 'さっき軽くしたばかりです。少し待ってから、もう一度試してください。',
  'compact.nothing': 'まだ中身がありません。',
  'compact.failed': '軽くできませんでした。中身は変わっていません。',
  'compact.rebased.title': '一部の変更を、当て直せませんでした',
  'compact.rebased.body':
    '軽くしている間の変更のうち {count} 件（行・列の出し入れ、もう無い場所への書き込みなど）は、当て直せませんでした。必要なら、もう一度してください。',
  'compact.dismiss': '閉じる',
  'compact.slides.near': 'このスライドは、書き換えの記録が大きくなっています。「軽くする」と、今の中身だけになります。',
  'compact.slides.full': 'このスライドは、書き換えの記録がいっぱいです。「軽くする」か、複製してから続けてください。',
} as const
