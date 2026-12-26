// ボードの画面（board/。T3a-5）の言葉。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
// キーは、どれも `board.` で始める（段1の言葉 `board.label` などは doc.ts（ja・en） にある）。

export const boardJa = {
  'board.canvas.loading': 'ボードを用意しています…',
  'board.canvas.failed': 'ボードの部品を読み込めませんでした。',
  'board.canvas.retry': 'もう一度読み込む',
  'board.notice.unsupported': '埋め込みと画像は、まだボードに置けません。置いたものは外しました。',
  'board.notice.invalid': '大きすぎるなどの理由で保存できない変更があったので、元に戻しました。',
  'board.notice.linkRemoved': 'http・https・mailto 以外のリンクは外しました。',
  'board.unsent.title': '保存できなかった変更があります',
  'board.unsent.body':
    '部屋に入らなかった {count} 個の変更を、画面から外して、部屋の中身に戻しました。文字があったものは、下に残してあります。',
  'board.unsent.label': '保存できなかった文字',
  'board.unsent.dismiss': '閉じる',
  'board.public.label': 'ボード（読むだけ）',
  'board.toolbar.label': 'ボードの道具',
  'board.toolbar.hint': '帯の中は左右の矢印で動きます。Esc でボードへ戻ります。',
  'board.tool.selection': '選択',
  'board.tool.hand': '手のひら（ボードを動かす）',
  'board.tool.text': '文字',
  'board.tool.frame': '枠（セクション）',
  'board.tool.note': '付箋',
  'board.tool.freedraw': 'ペン',
  'board.tool.shape': '図形（{shape}）',
  'board.tool.shapeMenu': '図形の形を選ぶ',
  'board.tool.arrow': '矢印',
  'board.shape.rectangle': '四角',
  'board.shape.ellipse': '楕円',
  'board.shape.diamond': 'ひし形',
  'board.empty.title': 'まっさらなボードです',
  'board.empty.body':
    '下の帯から付箋や図形を選んで、置きたい所を押します。エージェントに頼むと、ここに並べてくれます。',
  'board.agent.writing': '{name} が書いています',
  'board.agent.done': '完了',
  'board.agent.doneLong': '{name} の書き込みが終わりました',
  'board.agent.unnamed': 'エージェント',
  'board.capacity.nearTitle': 'このボードはもうすぐいっぱいです',
  'board.capacity.nearBody':
    '書き込みの記録が上限の 8 割に達しました。「軽くする」と、今の中身だけを残して続けて描けます（だれも描いていない時に、自動でも軽くします）。',
  'board.capacity.fullTitle': 'このボードはいっぱいです',
  'board.capacity.fullBody': 'これ以上は書き込めません。「軽くする」か、複製すると、今の中身から続けて描けます。',
  'board.capacity.duplicate': '複製して続ける',
  'board.capacity.dismiss': '閉じる',
  'board.capacity.failed': '複製できませんでした。少し待ってから、もう一度試してください。',
  // コメント（T3b-1）。
  'board.comments.add': 'コメントを付ける',
  'board.comments.addHint':
    '選んだ要素に付けます。選んでいなければ押した所に（キーボードなら画面の真ん中に）付けます。Ctrl/⌘+Alt+M',
  'board.comments.pick': 'コメントを付ける要素か場所を押してください。Esc でやめます。',
  'board.comments.pin': 'コメント {count} 件: {author}「{text}」',
  'board.comments.pinNoText': 'コメント {count} 件',
} as const
