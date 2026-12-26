// 共有のプロジェクトの画面（T4b-1。SPEC_projects v12 の 4.3、SPEC_oss_release v01 の 4.2）の言葉。英語は ../en/ の同じ名前のファイル。
// キーは、どれも `projectShare.` で始める（ほかの作業と重ならないように）。index.ts が広げて読み込む。
// プランの名前と値段は書かない（OSS 版にも出る画面）。止まっている間の文だけは、仕様の文のとおり「プランを上げる」と言う（T4b-2）。

export const projectShareJa = {
  // プロジェクトのホームの頭（共有の状態の1行と、そこから行く操作）
  'projectShare.state.onlyMe': 'メンバーと使う設定です。今は自分だけです',
  'projectShare.state.needsManager': 'このプロジェクトには、管理の人がいません',
  'projectShare.action.share': 'メンバーと使う',
  'projectShare.action.settings': '設定とメンバー',
  'projectShare.action.addMembers': 'メンバーを足す',
  'projectShare.action.appoint': '管理の人を決める',

  // 「メンバーと使う」の確かめ（3行まで。くわしい決まりは開いたときだけ）
  'projectShare.share.title': '「{name}」をメンバーと使いますか？',
  'projectShare.share.items': 'このプロジェクトの中の {count} 件を、これから足すメンバーが開けるようになります。',
  'projectShare.share.itemsMore':
    'このプロジェクトの中の {count} 件以上を、これから足すメンバーが開けるようになります。',
  'projectShare.share.itemsUnknown': 'このプロジェクトの中の項目を、これから足すメンバーが開けるようになります。',
  'projectShare.share.name': 'プロジェクトの名前は、メンバーにだけ見えるようになります。',
  'projectShare.share.undo': 'あとから「共有をやめる」で、いつでも戻せます。',
  'projectShare.share.details': 'くわしい決まり',
  'projectShare.share.detailRoles':
    'メンバーには役割があり、役割ごとにできることが決まっています。役割は「設定とメンバー」で変えられます。',
  'projectShare.share.detailAdmins': '組織の管理者でも、メンバーでなければ中の項目を開けません。',
  'projectShare.share.detailNamed': '項目を個別に共有した人は、これまでどおり開けます。',
  'projectShare.share.others': 'ほかの人の {count} 件は、組織の直下に戻します（持ち主に知らせます）。',
  'projectShare.share.othersAgree': 'ほかの人の項目を、組織の直下に戻すことに同意します',
  'projectShare.share.othersChanged': 'ほかの人の項目の数が変わりました。数を確かめて、もう一度同意してください。',
  'projectShare.share.submit': 'メンバーと使う',
  'projectShare.share.done': '「{name}」をメンバーと使えるようにしました',
  'projectShare.share.returned': 'ほかの人の {count} 件を、組織の直下に戻しました',
  'projectShare.share.failed': 'メンバーと使えるようにできませんでした。{reason}',

  // 「共有をやめる」の確かめ
  'projectShare.stop.action': '共有をやめる',
  'projectShare.stop.lead': 'メンバーは中の項目を開けなくなり、自分の整理用のプロジェクトに戻ります。',
  'projectShare.stop.title': '「{name}」の共有をやめますか？',
  'projectShare.stop.body':
    'メンバー {count} 人は、中の項目を開けなくなります（個別に共有した人は残ります）。ピン留めは外れます。プロジェクトの名前は、組織の全員に見えるようになります。',
  'projectShare.stop.submit': '共有をやめる',
  'projectShare.stop.done': '「{name}」の共有をやめました',
  'projectShare.stop.failed': '共有をやめられませんでした。{reason}',

  // 設定とメンバー（1ページ。上から 名前と説明 → 見える人 → メンバー → 取り消しにくい操作）
  'projectShare.settings.title': '設定とメンバー',
  'projectShare.settings.back': '「{name}」に戻る',
  'projectShare.settings.loading': '設定を読み込んでいます',
  'projectShare.settings.loadFailed': '設定を読めませんでした',
  'projectShare.settings.readOnly': '変えられるのは、管理の人だけです。',
  'projectShare.settings.notShared': 'このプロジェクトは、まだメンバーと使っていません。',
  'projectShare.about.title': '名前と説明',
  'projectShare.about.name': 'プロジェクトの名前',
  'projectShare.about.description': '説明',
  'projectShare.about.descriptionHint': '何のためのプロジェクトかを、メンバーに伝えます。',
  'projectShare.about.noDescription': '説明はまだありません。',
  'projectShare.about.save': '保存する',
  'projectShare.about.saved': '保存しました',
  'projectShare.about.failed': '保存できませんでした。{reason}',
  'projectShare.about.nameFailed': '説明は保存しました。名前は変えられませんでした。{reason}',
  'projectShare.about.descriptionFailed': '名前は変えました。説明は保存できませんでした。{reason}',
  'projectShare.visibility.title': '見える人',
  'projectShare.visibility.lead': 'メンバーのほかに、組織の全員にも見せるかを決めます。',
  'projectShare.visibility.label': '見える人',
  'projectShare.visibility.members': 'メンバーだけ',
  'projectShare.visibility.org.viewer': '組織の全員（閲覧できる）',
  'projectShare.visibility.org.commenter': '組織の全員（コメントできる）',
  'projectShare.visibility.org.editor': '組織の全員（編集できる）',
  'projectShare.visibility.saved': '見える人を変えました',
  'projectShare.members.title': 'メンバー',
  'projectShare.members.lead': '役割ごとに、できることが決まっています。',
  'projectShare.members.label': 'メンバーの一覧',
  'projectShare.members.name': '名前',
  'projectShare.members.role': '役割',
  'projectShare.members.you': '自分',
  'projectShare.members.guest': 'ゲスト',
  'projectShare.members.roleLabel': '{name} の役割',
  'projectShare.members.remove': '外す',
  'projectShare.members.removeLabel': '{name} を外す',
  'projectShare.members.removeTitle': '{name} を外しますか？',
  'projectShare.members.removeBody':
    '{name} は、このプロジェクトの中の項目を開けなくなります（個別に共有された項目は残ります）。',
  'projectShare.members.removed': '{name} を外しました',
  'projectShare.members.changed': '{name} の役割を「{role}」にしました',
  'projectShare.members.failed': 'できませんでした。{reason}',
  'projectShare.members.loadFailed': 'メンバーを読めませんでした',
  'projectShare.members.guestHidden': 'ゲストには、メンバーの一覧は出ません。',
  'projectShare.members.onlyYou': 'まだ自分だけです。メンバーを足すと、一緒に使えます。',
  'projectShare.members.unnamed': '名前のない人',
  'projectShare.add.title': 'メンバーを足す',
  'projectShare.add.lead': '組織の人から選びます。組織の外の人は、メールで招けます。',
  'projectShare.add.person': '組織の人',
  'projectShare.add.choose': '選んでください',
  'projectShare.add.none': '足せる組織の人はいません。',
  'projectShare.add.role': '役割',
  'projectShare.add.submit': '足す',
  'projectShare.add.done': '{name} を足しました',
  'projectShare.add.byEmail': '組織の外の人を、メールで招く',
  'projectShare.add.email': 'メールアドレス',
  'projectShare.add.invite': '招待を送る',
  'projectShare.danger.title': '取り消しにくい操作',
  'projectShare.danger.lead': 'ここの操作は、メンバー全員に関わります。',
  'projectShare.leave.title': 'このプロジェクトから抜ける',
  'projectShare.leave.lead': '抜けると、プロジェクトの役割では、中の項目を開けなくなります。',
  'projectShare.leave.action': '抜ける',
  'projectShare.leave.confirmTitle': '「{name}」から抜けますか？',
  'projectShare.leave.body1':
    '抜けると、プロジェクトの役割では、中の項目を開けなくなります（自分の項目と、個別に共有された項目は開けます）。',
  'projectShare.leave.bodyOrgWide': '抜けた後は、「組織の全員」の役割で開けます。',
  'projectShare.leave.body2': '自分の項目は、プロジェクトの中に残ります。メンバーは、今までどおり開けます。',
  'projectShare.leave.body3': '戻るには、管理の人に足してもらいます。',
  'projectShare.leave.done': '「{name}」から抜けました',
  'projectShare.leave.gone': 'もうメンバーではありません',
  'projectShare.leave.lastManager':
    '管理の人が自分だけなので、抜けられません。ほかのメンバーを管理の人にするか、「共有をやめる」を使ってください。',
  'projectShare.leave.conflict': 'ほかの人が先に変えました。',
  'projectShare.leave.failed': '抜けられませんでした。もう一度ためしてください。',
  'projectShare.delete.lead': '中の項目は消えずに、組織の直下へ戻ります。メンバーは開けなくなります。',

  // 役割の名前と、できること（9.1 の表を1行に）
  'projectShare.role.manager': '管理できる',
  'projectShare.role.editor': '編集できる',
  'projectShare.role.commenter': 'コメントできる',
  'projectShare.role.viewer': '閲覧できる',
  'projectShare.roleDesc.manager': '名前と説明、見える人、メンバーを決められます。共有をやめる・消すこともできます。',
  'projectShare.roleDesc.editor': '中で作る、項目を入れる、中身を直す、ピン留めができます。',
  'projectShare.roleDesc.commenter': '中の項目を読んで、コメントできます。',
  'projectShare.roleDesc.viewer': '中の項目を読めます。',

  // 管理の人を決める（管理の人がいないとき、組織の管理者が）
  'projectShare.appoint.title': '「{name}」の管理の人を決める',
  'projectShare.appoint.lead': 'このプロジェクトのメンバーから選びます。管理の人は、メンバーと設定を決められます。',
  'projectShare.appoint.person': '管理の人にする人',
  'projectShare.appoint.none': '選べる人がいません。このプロジェクトのメンバーに、組織のメンバーがいないためです。',
  'projectShare.appoint.submit': '管理の人にする',
  'projectShare.appoint.done': '{name} を管理の人にしました',
  'projectShare.appoint.loadFailed': '選べる人を読めませんでした',

  // 左のメニュー
  'projectShare.nav.shared': '共有',
  'projectShare.nav.guestProjects': 'ほかの組織',
  'projectShare.nav.needsManager': '管理の人がいません',

  // 移す窓の、開ける人の文
  'projectShare.move.into': 'このプロジェクトの {count} 人が開けるようになります。',
  'projectShare.move.intoGuests': 'このプロジェクトの {count} 人が開けるようになります（組織の外の人を含みます）。',
  'projectShare.move.out': '今のプロジェクトのメンバーは開けなくなります。個別に共有した人は残ります。',

  // 上限（1つのプロジェクトの人数。プランの話ではない）
  'projectShare.limit.members': '1つのプロジェクトに入れる人数の上限に達しました。使っていない人を外してください。',
  'projectShare.limit.shared':
    'この組織でメンバーと使えるプロジェクトの数の上限に達しました。使っていないプロジェクトの共有をやめてください。',

  // 断られたとき
  'projectShare.error.project_conflict': 'ほかの人が先に変えました。読み直してから、もう一度ためしてください。',
  'projectShare.error.project_not_shared': 'このプロジェクトは、メンバーと使う設定になっていません。',
  'projectShare.error.last_manager': '管理の人が1人は必要です。先に、ほかの人を管理の人にしてください。',
  'projectShare.error.member_not_eligible': 'この人は、この組織にいません。メールで招いてください。',
  'projectShare.error.manager_not_eligible':
    '管理の人には、このプロジェクトのメンバーで、組織のメンバーである人を選んでください。',
  'projectShare.error.guest_cannot_manage': 'ゲストは、管理の人になれません。',
  'projectShare.error.role_insufficient': 'この操作は、管理の人だけができます。',
  'projectShare.error.project_paused': '共有が止まっている間は、できません。',
  'projectShare.error.manager_needed': '先に、管理の人を決めてください。',

  // 共有が止まっている間（T4b-2。5.5）
  'projectShare.paused.manager':
    'このプロジェクトの共有は止まっています。メンバー {count} 人は、中の項目を開けません。何も消えていません。組織のプランを上げると、元に戻ります。',
  'projectShare.paused.member': 'このプロジェクトの共有は止まっています。組織の管理者に聞いてください。',
  'projectShare.paused.recheck': '確かめ直す',
  'projectShare.paused.resumed': '「{name}」の共有が元に戻りました',
  'projectShare.paused.still': 'まだ止まっています。組織のプランを上げてから、もう一度押してください。',
  'projectShare.paused.noCreate': '共有が止まっている間は、このプロジェクトの中で作れません。',
  'projectShare.paused.noWiden': '共有が止まっている間は、見える範囲を広げられません。狭めることはできます。',
  'projectShare.paused.noRaise': '共有が止まっている間は、役割を上げられません。下げることと、外すことはできます。',
  'projectShare.paused.noAdd': '共有が止まっている間は、メンバーを足せません。',
  'projectShare.paused.noInvite': '共有が止まっている間は、招けません。今ある招待は取り消せます。',
  'projectShare.stop.paused': '組織のプランを上げても、メンバーとピン留めは戻りません。',
  'projectShare.nav.paused': '停止中',
  'projectShare.error.recheck_limited': '少し前に確かめたばかりです。1分ほど待って、もう一度押してください。',
  'projectShare.error.limits_unavailable': '今は確かめられません。少し後で、もう一度押してください。',
} as const
