// 承認の画面の、共有のプロジェクトへ移す頼みの言葉（T6）。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
// キーは `approval.move.` か、承認の画面の種類ごとの言葉（`approval.title.move` など）。

export const approvalMoveJa = {
  'approval.title.move': 'エージェントが、項目を共有のプロジェクトへ移そうとしています',
  'approval.move.lead': '承認すると、このプロジェクトのメンバー全員が開けるようになります。',
  'approval.move.details': '移す内容',
  'approval.move.destination': '行き先',
  'approval.move.members': 'メンバー {count} 人',
  'approval.move.guests': '組織の外の人にも見えます',
  'approval.move.hidden': '行き先は、今のあなたには見えません。',
  'approval.move.binding':
    '元にした番号は {n} です。このあと項目の場所・共有・題が変わると、この頼みは無効になります。',
  'approval.state.approved.bodyMove': '項目を移しました。',
} as const
