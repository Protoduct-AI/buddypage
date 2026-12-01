// 退会（TK-5。SPEC v08 の 7.5、2a 章 X3）の言葉。ja.ts・en.ts が、この2つを広げて読み込む。
// 設定の画面の区切りは `account.`、起動の時の「退会の手続き中」の画面は `app.deletionPending.`。

export const accountJa = {
  'account.title': 'アカウント',
  'account.lead': '退会すると、すぐにログインできなくなり、{days} 日の後に、あなたのものが元に戻せない形で消えます。',
  'account.delete': '退会する',
  'account.deleteTitle': '退会しますか',
  'account.deleteLead':
    '申し込むと、すぐにログインできなくなります。{days} 日のあいだは、ログインして取り消せます。その後は元に戻せません。',
  'account.goes': '消えるもの',
  'account.goes.personal': '個人の場所の文書など {count} 件（版・画像・ごみ箱の中を含む）',
  'account.goes.keys': 'API キー {keys} 本と、つないだエージェント {agents} 件',
  'account.goes.profile': '名前・メールアドレス・アイコンと、ログインのアカウント',
  'account.goes.mail': 'メールの控え、招待、アプリの中の知らせ',
  'account.goes.links': '公開リンク（猶予の間は開いたままで、消えると開けなくなります）',
  'account.moves':
    'ほかの人のチームの組織で、あなたが持ち主の文書など {count} 件は、その組織のオーナー（いなければ管理者かメンバー）に移ります。',
  'account.stays': '残るもの',
  'account.stays.comments': 'ほかの人の組織に書いたコメントは、「退会した人」として残ります。',
  'account.stays.audit': '監査の記録には、あなたの ID だけが残ります（名前やメールアドレスは残りません）。',
  'account.stays.billing': '請求の記録は、税の決まりにより、支払いの会社の側に残ります。',
  'account.stays.consent': '規約への同意の記録（同意した文の種類・版・時刻と、あなたの ID）は残ります。',
  'account.orgs': '自分だけがオーナーのチームの組織',
  'account.orgs.lead': '先に、その組織の設定でオーナーを渡すか、ここで組織ごと消すかを選んでください。',
  'account.orgs.deleteWith': '「{name}」を組織ごと消す（ほかのメンバー {others} 人、文書など {items} 件）',
  'account.blocked.subscription': '有料のプランが残っている組織があります。先にプランを止めてから、退会してください。',
  'account.blocked.other': 'いまは退会できません。少し待ってから、もう一度ためしてください。',
  'account.confirm': '{days} 日の後に、元に戻せない形で消えることを理解しました',
  'account.deleteConfirm': '退会を申し込む',
  'account.failed': '退会を申し込めませんでした。{reason}',
  'account.error.orgs': '自分だけがオーナーのチームの組織が増えました。窓を開き直してください。',
  'account.error.notActive': 'このアカウントは、もう退会を申し込んであります。画面を読み直してください。',
  'account.loading': '読み込んでいます…',
  'account.loadFailed': '読み込めませんでした。もう一度ためしてください。',
  'app.deletionPending.title': '退会の手続き中です',
  'app.deletionPending.body': '{date} に、このアカウントのものがすべて消えます。取り消すと、元どおり使えます。',
  'app.deletionPending.cancel': '退会を取り消す',
  'app.deletionPending.signOut': 'ログアウト',
  'app.deletionPending.failed': '取り消せませんでした。もう一度ためしてください。',
} as const

export const accountEn: Record<keyof typeof accountJa, string> = {
  'account.title': 'Account',
  'account.lead':
    'If you delete your account, you are signed out right away, and after {days} days everything of yours is erased for good.',
  'account.delete': 'Delete account',
  'account.deleteTitle': 'Delete your account?',
  'account.deleteLead':
    'Once you ask, you can no longer sign in to use the app. For {days} days you can sign in and cancel. After that it cannot be undone.',
  'account.goes': 'What is erased',
  'account.goes.personal':
    '{count} documents and other items in your personal space (with versions, images and the trash)',
  'account.goes.keys': '{keys} API keys and {agents} connected agents',
  'account.goes.profile': 'Your name, email address, picture and sign-in account',
  'account.goes.mail': 'Email records, invitations and in-app notices',
  'account.goes.links': 'Public links (they stay open during the grace period and stop working once erased)',
  'account.moves':
    "{count} items you own in other people's team organizations move to that organization's owner (or an admin or member if there is none).",
  'account.stays': 'What stays',
  'account.stays.comments': "Comments you wrote in other people's organizations stay, shown as from a deleted account.",
  'account.stays.audit': 'The audit log keeps only your ID (no name or email address).',
  'account.stays.billing': 'Billing records stay with the payment company, as tax rules require.',
  'account.stays.consent': 'Your terms consent records (which text, its version, the time, and your ID) stay.',
  'account.orgs': 'Team organizations you alone own',
  'account.orgs.lead': "Hand each one over in that organization's settings first, or choose to delete it here.",
  'account.orgs.deleteWith': 'Delete "{name}" with my account ({others} other members, {items} items)',
  'account.blocked.subscription':
    'An organization you own still has a paid plan. Stop the plan first, then delete your account.',
  'account.blocked.other': 'The account cannot be deleted right now. Wait a little and try again.',
  'account.confirm': 'I understand that after {days} days this is erased for good',
  'account.deleteConfirm': 'Delete my account',
  'account.failed': 'The account could not be deleted. {reason}',
  'account.error.orgs': 'There is another team organization you alone own. Open this window again.',
  'account.error.notActive': 'This account is already scheduled for deletion. Reload the page.',
  'account.loading': 'Loading…',
  'account.loadFailed': 'This could not be loaded. Please try again.',
  'app.deletionPending.title': 'This account is scheduled for deletion',
  'app.deletionPending.body':
    'On {date}, everything in this account will be erased. Cancel to keep using it as before.',
  'app.deletionPending.cancel': 'Cancel the deletion',
  'app.deletionPending.signOut': 'Sign out',
  'app.deletionPending.failed': 'The deletion could not be cancelled. Please try again.',
}
