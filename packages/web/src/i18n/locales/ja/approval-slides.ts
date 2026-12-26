// 承認の画面の、スライドの書き込みの言葉（TL-3）。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
// キーは `approval.slides.` か、承認の画面の種類ごとの言葉（`approval.kind.slides` など）。

export const approvalSlidesJa = {
  'approval.kind.slides': 'スライド',
  'approval.title.slidesEdit': 'エージェントが、公開中のスライドを書き換えようとしています',
  'approval.slides.lead':
    'このスライドは公開リンクで共有されています。承認すると、リンクを知っている人にも、変えた後のスライドが見えます。',
  'approval.slides.binding':
    '承認する前に、名指ししたスライドや欄、足す・動かす先のスライドが変わる・消えるか、共有・題が変わると、この頼みは使えなくなります。',
  'approval.slides.create': '空のスライドに、下のスライドを全部置きます。',
  'approval.slides.summary': '足す {added}・直す {edited}・並べ替える {moved}・消す {deleted}',
  'approval.slides.details': '変わるスライド（{n}）',
  'approval.slides.row': '{n} 枚目のスライド',
  'approval.slides.number': '{n} 枚目',
  'approval.slides.none': '変わるスライドはありません。',
  'approval.slides.change.add': '足す',
  'approval.slides.change.edit': '直す',
  'approval.slides.change.move': '並べ替える',
  'approval.slides.change.delete': '消す',
  'approval.slides.layoutChange': '型: {before} → {after}',
  'approval.slides.moved': '並びの位置が変わります。',
  'approval.slides.empty': '（空）',
  'approval.slides.hiddenSlot': '隠れた欄（この型では見えませんが、中身は残り、型を替えると出ます）',
  'approval.slides.slot.title': '題',
  'approval.slides.slot.subtitle': '副題',
  'approval.slides.slot.body': '本文',
  'approval.slides.slot.body2': '本文（右）',
  'approval.slides.slot.image': '画像',
  'approval.slides.slot.notes': '発表者ノート',
  'approval.slides.chapter': '章',
  'approval.slides.layout.title': '表紙',
  'approval.slides.layout.section': '区切り',
  'approval.slides.layout.content': '題と本文',
  'approval.slides.layout.two_column': '2段',
  'approval.slides.layout.image_left': '画像が左',
  'approval.slides.layout.image_right': '画像が右',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'HTML のソース（違う所）',
  'approval.slides.deck': 'デッキ全体（テーマと共通の CSS）',
  'approval.slides.css': '共通の CSS（違う所）',
  'approval.slides.themeDefault': '（既定）',
  'approval.slides.theme.colors': '色',
  'approval.slides.theme.fonts': '書体',
  'approval.slides.theme.space': '余白',
  'approval.slides.theme.radius': '角の丸み',
  'approval.state.approved.bodySlides': 'スライドを変えました。',
  'approval.state.notCarriedOut.bodySlides':
    '承認は受け付けましたが、変更が入ったかを確かめられませんでした。スライドを開いて確かめ、変わっていなければ、エージェントに頼み直してもらってください。',
  'approval.invalid.content_changed_slides':
    '頼みの後で、名指ししたスライドや欄、足す・動かす先のスライドが、書き換えられた・動いた・消えました。',
  'approval.slides.layoutRemoved':
    'この頼みは、なくなったスライドの型を書きます。承認しても実行できません。エージェントに、HTML のスライドで頼み直してもらってください。',
} as const
