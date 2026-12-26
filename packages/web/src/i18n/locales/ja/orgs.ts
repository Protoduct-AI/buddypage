// 組織の切り替え・作る・名前を変える・消す（TK-1b）の言葉。英語は ../en/ の同じ名前のファイル。index.ts が広げて読み込む。
// キーは、どれも `org.` で始める。

export const orgsJa = {
  'org.switcher': '組織を切り替える（今は {name}）',
  'org.menuTitle': '組織',
  'org.none': '組織がありません',
  'org.personal': '個人',
  'org.role.owner': 'オーナー',
  'org.role.admin': '管理者',
  'org.role.member': 'メンバー',
  'org.switched': '{name} に切り替えました',
  'org.switchFailed': '組織を切り替えられませんでした。もう一度ためしてください。',
  'org.settings': '組織の設定',
  'org.create': '組織を作る',
  'org.createTitle': '組織を作る',
  'org.createLead': 'チームで使う組織を作ります。作ったあなたがオーナーになり、ほかの人は設定から招けます。',
  'org.nameLabel': '組織の名前',
  'org.createButton': '作る',
  'org.created': '{name} を作りました',
  'org.error.notAllowed':
    'このアカウントでは、まだ組織を作れません。サービスの運営に、組織を作れるよう頼んでください。',
  'org.error.limit': 'オーナーになれる組織は 10 までです。使っていない組織を消してから、もう一度ためしてください。',
  'org.error.name': '名前は 1〜80 文字で、1行で書いてください。',
  'org.error.generic': '組織を作れませんでした。少し待ってから、もう一度ためしてください。',
  // ほかの組織のもの（ゲストとして見えるもの）に添える札。
  'org.from': '{name} から',
  'org.fromPersonal': '個人の場所から',
  // 設定の画面の「組織」の区切り（名前を変える・空の組織を消す）。
  'org.rename': '名前を変える',
  'org.renameTitle': '組織の名前を変える',
  'org.renamed': '名前を変えました',
  'org.renameFailed': '名前を変えられませんでした。{reason}',
  'org.delete': '組織を消す',
  'org.deleteTitle': '「{name}」を消しますか',
  'org.deleteLead':
    '消せるのは、文書が1つも無く（ごみ箱の中も）、ほかのメンバーが居ない組織だけです。消した組織は戻せません。まだ受けていない招待も取り消されます。',
  'org.deleteConfirm': '消す',
  'org.deleted': '組織を消しました',
  'org.deleteFailed': '組織を消せませんでした。{reason}',
  'org.error.notEmpty': '文書（ごみ箱の中を含む）か、ほかのメンバーが残っています。',
  'org.error.owner': '組織を消せるのはオーナーだけです。',
  // あなたの所属（TK-1d。持ち主を渡す・抜ける）。
  'org.error.notTeam': 'チームの組織でだけできます。個人の場所は、あなたのものです。',
  'org.membership.title': 'あなたの所属',
  'org.membership.lead': 'この組織でのあなたの役割は「{role}」です。',
  'org.handOver': 'オーナーを渡す',
  'org.handOverTitle': '「{name}」のオーナーを渡す',
  'org.handOverLead':
    '選んだ人がオーナーになり、あなたは下で選ぶ役割になります。オーナーに戻るには、新しいオーナーに頼む必要があります。',
  'org.handOverTo': '新しいオーナー',
  'org.handOverNone': '渡せる人がいません。先にメンバーを招いてください（ゲストには渡せません）。',
  'org.handOverKeep': '渡した後のあなたの役割',
  'org.handOverConfirm': '渡す',
  'org.handedOver': '{name} にオーナーを渡しました',
  'org.handOverFailed': 'オーナーを渡せませんでした。{reason}',
  'org.leave': 'この組織から抜ける',
  'org.leaveTitle': '「{name}」から抜けますか',
  'org.leaveLead':
    '抜けると、この組織の文書を開けなくなります。この組織に戻るには、もう一度招いてもらう必要があります。',
  'org.leaveShares': 'あなたあての、この組織の文書への共有 {count} 件も取り消されます。',
  'org.leaveKeys':
    'API キーとつないだエージェントは、ほかの組織ではそのまま使えます。この組織のものには届かなくなります。',
  'org.leaveLastOwner': 'あなたはこの組織のただ1人のオーナーです。先にほかの人にオーナーを渡してから抜けてください。',
  'org.leaveOwned':
    'あなたが持ち主の文書・ボードが {count} 件あります（ごみ箱の中も含む）。引き継ぐ人を選んでください。',
  'org.leaveNoRecipient': '引き継げる人がいません。先にメンバーを招くか、文書を消してください。',
  'org.leaveRecipient': '引き継ぐ人',
  'org.leaveConfirm': '抜ける',
  'org.left': '「{name}」から抜けました',
  'org.leaveFailed': '抜けられませんでした。{reason}',
  'org.loading': '読み込んでいます…',
  'org.loadFailed': '読み込めませんでした。閉じて、もう一度ためしてください。',
} as const
