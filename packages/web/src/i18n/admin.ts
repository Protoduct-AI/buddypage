// 管理者の設定と監査の記録（TC-3。shell/settings/admin.tsx・audit.tsx）の言葉。ja.ts・en.ts が広げて読み込む。
// キーは、どれも `admin.` で始める（ほかの作業と重ならないように）。

export const adminJa = {
  'admin.title': '組織の決まり',
  'admin.lead': '管理者が、組織の全員に効く決まりを選びます。変えるとすぐに効き、監査の記録に残ります。',
  'admin.readOnly': 'この決まりを変えられるのは、組織の管理者だけです。',
  'admin.on': 'オン',
  'admin.off': 'オフ',
  'admin.saved': '保存しました',
  'admin.save': '保存',
  'admin.saving': '保存中',

  'admin.externalSharing': '外部共有',
  'admin.externalSharingHelp':
    '組織の外の人（ゲスト）との共有と、公開リンク。オフにすると、ゲストは開けなくなり、公開リンクも止まります。オンに戻すと再開します。',
  'admin.publicLinks': '公開リンク',
  'admin.publicLinksHelp':
    'ログインなしで読めるリンク。オフにすると、今あるリンクが止まり、新しく作れません。リンクは消えず、オンに戻すと同じリンクが再開します。',
  'admin.pages': 'ページ',
  'admin.pagesHelp':
    '人の書いたコードが動く種類。オフにすると、新しく作れず、ページの公開リンクが止まります。今あるページは、開いて書き出せます。',
  'admin.agents': 'エージェント（API キーと MCP）',
  'admin.agentsHelp':
    'オフにすると、この組織の文書などに、API キーでも、つないだエージェントでも届きません。鍵は消えず、オンに戻すと使えます。',

  'admin.invitePolicy': '組織に人を招ける人',
  'admin.invitePolicyHelp': 'メンバーも招けるようにすると、メンバーは「メンバー」としてだけ招けます。',
  'admin.invitePolicy.admins': '管理者だけ',
  'admin.invitePolicy.members': 'メンバーも',

  'admin.domains': '招ける相手のメールのドメイン',
  'admin.domainsHelp':
    'メールでの招待と、組織の外の人への新しい共有を、このドメインの人だけにします。空なら制限なし。1行に1つ（例: example.com）。下の階層は含みません。',
  'admin.domainsLabel': 'ドメイン（1行に1つ）',
  'admin.domainsNone': '制限なし',
  'admin.domainsBroken': '保存されているドメインの一覧を読めません。今はだれも招けません。保存し直してください。',

  'admin.report': '通報の宛先',
  'admin.reportHelp':
    '公開リンクの画面に「通報する」を出します。https で始まる URL か、メールアドレス。空なら出しません。',
  'admin.reportLabel': '通報の宛先（URL かメール）',
  'admin.reportNone': '出していません',
  'admin.reportLink': '通報する',

  'admin.error.invalid_setting': '値の形が違います。',
  'admin.error.conflict': 'ほかの管理者が同時に変えました。読み直してから、もう一度。',

  // 監査の記録
  'audit.title': '監査の記録',
  'audit.lead': 'だれが、いつ、何をしたか。共有・招待・メンバー・設定の変更が残ります。文書の題や中身は入りません。',
  'audit.csv': 'CSV で書き出す',
  'audit.csvNote': 'CSV には、新しいものから 10,000 件までが入ります。',
  'audit.more': 'さらに読む',
  'audit.empty': 'まだ記録はありません',
  'audit.error': '監査の記録を読めませんでした',
  'audit.col.time': '時刻',
  'audit.col.who': 'した人',
  'audit.col.action': 'したこと',
  'audit.col.target': '対象',
  'audit.col.detail': '前後の値',
  'audit.who.system': 'サーバー',
  'audit.who.agent': '{name} のエージェント',
  'audit.tableLabel': '監査の記録の表',
} as const

export const adminEn: Record<keyof typeof adminJa, string> = {
  'admin.title': 'Organization rules',
  'admin.lead':
    'Administrators choose rules that apply to everyone in the organization. Changes take effect at once and are kept in the audit log.',
  'admin.readOnly': 'Only administrators of the organization can change these rules.',
  'admin.on': 'On',
  'admin.off': 'Off',
  'admin.saved': 'Saved',
  'admin.save': 'Save',
  'admin.saving': 'Saving',

  'admin.externalSharing': 'External sharing',
  'admin.externalSharingHelp':
    'Sharing with people outside the organization (guests) and public links. When off, guests cannot open anything and public links stop. Turning it on again resumes them.',
  'admin.publicLinks': 'Public links',
  'admin.publicLinksHelp':
    'Links anyone can read without signing in. When off, existing links stop and new ones cannot be made. Links are kept; turning this on again resumes the same links.',
  'admin.pages': 'Pages',
  'admin.pagesHelp':
    'The kind that runs code people write. When off, new pages cannot be made and public links to pages stop. Existing pages can still be opened and exported.',
  'admin.agents': 'Agents (API keys and MCP)',
  'admin.agentsHelp':
    'When off, neither API keys nor connected agents can reach anything in this organization. Keys are kept and work again when this is turned on.',

  'admin.invitePolicy': 'Who can invite people to the organization',
  'admin.invitePolicyHelp': 'If members can invite too, they can invite people as members only.',
  'admin.invitePolicy.admins': 'Administrators only',
  'admin.invitePolicy.members': 'Members too',

  'admin.domains': 'Email domains people can be invited from',
  'admin.domainsHelp':
    'Email invitations and new shares with people outside the organization are limited to these domains. Empty means no limit. One per line (for example example.com). Subdomains are not included.',
  'admin.domainsLabel': 'Domains (one per line)',
  'admin.domainsNone': 'No limit',
  'admin.domainsBroken': 'The saved domain list cannot be read, so nobody can be invited right now. Save it again.',

  'admin.report': 'Where to report',
  'admin.reportHelp':
    'Shows “Report” on public link pages. An address starting with https, or an email address. Empty hides it.',
  'admin.reportLabel': 'Report address (URL or email)',
  'admin.reportNone': 'Not shown',
  'admin.reportLink': 'Report',

  'admin.error.invalid_setting': 'The value is not in the right form.',
  'admin.error.conflict': 'Another administrator changed this at the same time. Reload, then try again.',

  'audit.title': 'Audit log',
  'audit.lead':
    'Who did what, and when: sharing, invitations, members and settings. Titles and content of documents are not included.',
  'audit.csv': 'Export CSV',
  'audit.csvNote': 'The CSV holds up to the newest 10,000 entries.',
  'audit.more': 'Load more',
  'audit.empty': 'Nothing has been recorded yet',
  'audit.error': 'The audit log could not be loaded',
  'audit.col.time': 'Time',
  'audit.col.who': 'Who',
  'audit.col.action': 'What',
  'audit.col.target': 'Target',
  'audit.col.detail': 'Before and after',
  'audit.who.system': 'Server',
  'audit.who.agent': '{name}’s agent',
  'audit.tableLabel': 'Audit log table',
}
