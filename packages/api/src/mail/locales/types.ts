// メールと止めるページの文の表（SPEC_i18n_v01 4.5 M4・M5）。言語ごとに1つのファイル（locales/<印>.ts）。
//
// - メールには、キーごとの英語への落とし（画面の辞書のような）が無い。だから、10 の言語の表は、どれも全部のキーを持つ
//   （`MailTexts` の型。1つでも欠けると型の検査で落ちる）。
// - 置き場所の印は `{who}`（したことの主）・`{actor}`（名前）・`{title}`（題。括りの記号は、その言語の文の中に書く）・
//   `{kind}`（種類の言葉。冠詞などを含めて、その言語の文に入る形）・`{product}`（製品の名前）・`{choice}`（止めたもの）。
// - ベータの言語（日本語・英語のほか）の文は全部が重い文（8.5）。訳した時の英語の文のハッシュを `_source.json` に持つ。
//   英語の文を変えたら、ベータの文を訳し直して、ハッシュを書き直す（mail/locales.test.ts が落ちる）。

export const MAIL_TEXT_KEYS = [
  // 言葉
  'someone',
  'agent',
  'item',
  'untitled',
  'open',
  'person',
  'kind.doc',
  'kind.board',
  'kind.page',
  'kind.sheet',
  'kind.slides',
  'footerNotify',
  'footerInvite',
  'unsubscribe',
  'sentBy',
  // ひな形（題と1行目）
  'invite.artifact.subject',
  'invite.artifact.lead',
  'invite.org.subject',
  'invite.org.lead',
  'invite.project.subject',
  'invite.project.lead',
  'notify.mention.subject',
  'notify.mention.lead',
  'notify.reply.subject',
  'notify.reply.lead',
  'notify.approval.subject',
  'notify.approval.lead',
  'notify.question.subject',
  'notify.question.lead',
  'notify.comment.subject',
  'notify.comment.lead',
  // 止めるページ（routes/mail.ts）
  'page.title',
  'page.heading',
  'page.choose',
  'page.stop.category',
  'page.stop.from',
  'page.stop.all',
  'page.done.heading',
  'page.done.body',
  'page.unusable.heading',
  'page.unusable.body',
  'page.badChoice',
  'page.tryLater',
  'page.tooMany',
] as const

export type MailTextKey = (typeof MAIL_TEXT_KEYS)[number]
export type MailTexts = Readonly<Record<MailTextKey, string>>
