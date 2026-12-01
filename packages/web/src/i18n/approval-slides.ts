// 承認の画面の、スライドの書き込みの言葉（TL-3）。ja.ts・en.ts が、この2つを広げて読み込む。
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
  'approval.slides.layout.title': '表紙',
  'approval.slides.layout.section': '区切り',
  'approval.slides.layout.content': '題と本文',
  'approval.slides.layout.two_column': '2段',
  'approval.slides.layout.image_left': '画像が左',
  'approval.slides.layout.image_right': '画像が右',
  'approval.state.approved.bodySlides': 'スライドを変えました。',
  'approval.state.notCarriedOut.bodySlides':
    '承認は受け付けましたが、変更が入ったかを確かめられませんでした。スライドを開いて確かめ、変わっていなければ、エージェントに頼み直してもらってください。',
  'approval.invalid.content_changed_slides':
    '頼みの後で、名指ししたスライドや欄、足す・動かす先のスライドが、書き換えられた・動いた・消えました。',
} as const

export const approvalSlidesEn: Record<keyof typeof approvalSlidesJa, string> = {
  'approval.kind.slides': 'Slides',
  'approval.title.slidesEdit': 'An agent wants to change a publicly shared slide deck',
  'approval.slides.lead':
    'This slide deck is shared through a public link. If you approve, people with the link will see the changed slides too.',
  'approval.slides.binding':
    'If a slide or slot it names, or a slide it places things after, changes or is deleted, or the sharing or title changes before you approve, this request can no longer be used.',
  'approval.slides.create': 'All the slides below are placed in the empty deck.',
  'approval.slides.summary': 'Add {added} · change {edited} · reorder {moved} · delete {deleted}',
  'approval.slides.details': 'Slides that change ({n})',
  'approval.slides.row': 'Slide change {n}',
  'approval.slides.number': 'Slide {n}',
  'approval.slides.none': 'No slide changes.',
  'approval.slides.change.add': 'Add',
  'approval.slides.change.edit': 'Change',
  'approval.slides.change.move': 'Reorder',
  'approval.slides.change.delete': 'Delete',
  'approval.slides.layoutChange': 'Layout: {before} → {after}',
  'approval.slides.moved': 'Its place in the order changes.',
  'approval.slides.empty': '(empty)',
  'approval.slides.hiddenSlot':
    'Hidden slot (this layout does not show it, but its content is kept and shows when the layout changes)',
  'approval.slides.slot.title': 'Title',
  'approval.slides.slot.subtitle': 'Subtitle',
  'approval.slides.slot.body': 'Body',
  'approval.slides.slot.body2': 'Body (right)',
  'approval.slides.slot.image': 'Image',
  'approval.slides.layout.title': 'Title',
  'approval.slides.layout.section': 'Section',
  'approval.slides.layout.content': 'Title and body',
  'approval.slides.layout.two_column': 'Two columns',
  'approval.slides.layout.image_left': 'Image on the left',
  'approval.slides.layout.image_right': 'Image on the right',
  'approval.state.approved.bodySlides': 'The slide deck was changed.',
  'approval.state.notCarriedOut.bodySlides':
    'The approval was received, but we could not confirm the change was made. Open the slide deck to check, and if it did not change, ask the agent to request it again.',
  'approval.invalid.content_changed_slides':
    'After the request, a slide or slot it names, or a slide it places things after, was rewritten, moved or deleted.',
}
