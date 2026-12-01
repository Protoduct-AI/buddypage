// メールのひな形（TM-1。SPEC v08 6.1）。日本語・英語、文字だけと HTML。
//
// 決まり:
// - **中身を入れない。** 入れてよいのは、だれが（名前）・何をしたか（決まった言葉）・開くリンク・止めるリンクだけ。
//   通知は、受け取る人が見られる題だけ（送る前に権限を見た後で、呼ぶ側が渡す）。招待は、題も組織の名前も入れない
//   （まだ受けていない招待のメールは、転送されうるため）。本文・コメントの文・スニペットを受ける引数は、無い。
// - **利用者の入れた文字（名前・題）は、HTML として入らない**（`escapeHtml`）。改行・制御文字・向きを変える文字・
//   幅の無い文字は消し、長さを切る（題に改行を入れて、ヘッダーや本文を偽るのを止める）。
// - **名前・題が、リンクやメールの住所に見えるときは、使わない**（決まった言葉に替える）。当方の名前で、知らない人に
//   「ここを開け」と送らせないため（12章「迷惑メールを送らされる」）。
// - リンクは、`PUBLIC_ORIGIN` と当方の道からだけ作る。利用者の入れた URL は入らない。
// - 見た目は、ほぼ白と黒、黒地に白文字のボタン、丸み（見た目 C）。書体は端末の標準のゴシック。

import { PRODUCT } from '@app/shared'

export type MailLocale = 'ja' | 'en'
export const MAIL_LOCALES: readonly MailLocale[] = ['ja', 'en']

/** 文書などの種類（題の代わりに出す言葉）。 */
export type MailArtifactKind = 'doc' | 'board' | 'page' | 'sheet' | 'slides'

export const MAIL_TEMPLATES = {
  /** 文書などに招かれた（TM-2）。 */
  'invite.artifact': { kind: 'invite', category: 'invite' },
  /** 組織に招かれた（TM-2）。 */
  'invite.org': { kind: 'invite', category: 'invite' },
  /** メンションされた（TM-3）。 */
  'notify.mention': { kind: 'notify', category: 'mention' },
  /** 自分のコメントに返信が付いた（TM-3）。 */
  'notify.reply': { kind: 'notify', category: 'reply' },
  /** 承認を頼まれた（TM-3）。 */
  'notify.approval': { kind: 'notify', category: 'approval' },
  /** 質問のカードが出た（TM-3）。 */
  'notify.question': { kind: 'notify', category: 'question' },
  /** 自分が持ち主の文書などに、新しいスレッドが付いた（TM-3。X19 の (a)）。 */
  'notify.comment': { kind: 'notify', category: 'comment' },
} as const satisfies Record<string, { kind: 'invite' | 'notify'; category: string }>

export type MailTemplate = keyof typeof MAIL_TEMPLATES
export const isMailTemplate = (value: unknown): value is MailTemplate =>
  typeof value === 'string' && Object.hasOwn(MAIL_TEMPLATES, value)

export interface MailRenderInput {
  template: MailTemplate
  locale: MailLocale
  /** したことの主の表示名（空・使えない形なら、決まった言葉）。 */
  actorName: string | null
  /** 通知だけ: したことの主がエージェント（名前は使わず「エージェント」と書く。TM-3）。 */
  actorIsAgent?: boolean
  /** 通知だけ: 受け取る人が今見られる題。招待では渡しても使わない。 */
  title?: string | null
  artifactKind?: MailArtifactKind | null
  /** 開くリンク（絶対 URL。呼ぶ側が PUBLIC_ORIGIN から作る）。 */
  openUrl: string
  /** 止めるページ（絶対 URL）。 */
  unsubscribeUrl: string
}

export interface RenderedMail {
  subject: string
  text: string
  html: string
}

// ---------------------------------------------------------------------------------------------
// 利用者の文字の扱い
// ---------------------------------------------------------------------------------------------

/** 消す文字: 制御文字（改行を含む）、向きを変える文字、幅の無い文字、行・段落の区切り、BOM。 */
const STRIP_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
]
const hex4 = (n: number) => `\\u${n.toString(16).padStart(4, '0')}`
// 文字の番号から組み立てる（見えない文字を、ソースに直に書かないため）。
const STRIP = new RegExp(
  `[${STRIP_RANGES.map(([a, b]) => (a === b ? hex4(a) : `${hex4(a)}-${hex4(b)}`)).join('')}]`,
  'g',
)

/**
 * リンク・住所に見える形。`://`、`www.`、`@`、IP の数と、**文字か数字の後に点、その後に字が2つ以上**（最上位のドメインを
 * 並べない。一覧に無いもの（.live、.ai など）も通さないため。レビュー1の指摘）。点は半角・全角・半角の句点。日本語の句点
 * 「。」は、後ろが英字のときだけ（「計画。次へ」は通す）。「J. Smith」のような名前も、決まった言葉に替わる（安全な側）。
 */
const LINK_LIKE =
  /:\/\/|\bwww\.|@|[\p{L}\p{N}-]\s*[.．｡]\s*\p{L}{2,}|[\p{L}\p{N}-]\s*。\s*[a-z]{2,}|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu

/** 利用者の文字を、1行の短い文にする。使えない形なら null。 */
export function cleanUserText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.normalize('NFKC').replace(STRIP, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned === '') return null
  if (LINK_LIKE.test(cleaned)) return null
  const chars = Array.from(cleaned)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : cleaned
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const NAME_MAX = 40
const TITLE_MAX = 60

// ---------------------------------------------------------------------------------------------
// 言葉
// ---------------------------------------------------------------------------------------------

const KIND_WORD: Record<MailLocale, Record<MailArtifactKind, string>> = {
  ja: { doc: '文書', board: 'ボード', page: 'ページ', sheet: 'シート', slides: 'スライド' },
  en: { doc: 'document', board: 'board', page: 'page', sheet: 'spreadsheet', slides: 'presentation' },
}

const WORDS = {
  ja: {
    someone: 'ほかの利用者',
    agent: 'エージェント',
    item: 'もの',
    untitled: '無題',
    open: '開く',
    footerNotify: 'この知らせを受け取りたくないときは、次のページで止められます。',
    footerInvite: 'この人からの招待を受け取りたくないときは、次のページで止められます。',
    unsubscribe: '受け取りを止める',
    sentBy: `${PRODUCT.name} から送っています。返信はできません。`,
  },
  en: {
    someone: 'Another user',
    agent: 'An agent',
    item: 'item',
    untitled: 'Untitled',
    open: 'Open',
    footerNotify: 'If you no longer want these emails, you can turn them off on this page.',
    footerInvite: 'If you no longer want invitations from this person, you can turn them off on this page.',
    unsubscribe: 'Unsubscribe',
    sentBy: `Sent by ${PRODUCT.name}. Replies are not read.`,
  },
} as const

type Line = { subject: string; lead: string }

function lines(input: MailRenderInput, actor: string, title: string, kindWord: string): Line {
  const ja = input.locale === 'ja'
  // 通知の「だれが」。人は「名前 さん」、エージェントは「エージェント」（TM-3）。
  const who = input.actorIsAgent ? WORDS[input.locale].agent : ja ? `${actor} さん` : actor
  switch (input.template) {
    case 'invite.artifact':
      return ja
        ? {
            subject: `${actor} さんが${kindWord}を共有しました`,
            lead: `${actor} さんが、あなたと${kindWord}を共有しました。`,
          }
        : { subject: `${actor} shared a ${kindWord} with you`, lead: `${actor} shared a ${kindWord} with you.` }
    case 'invite.org':
      return ja
        ? {
            subject: `${actor} さんがチームに招待しました`,
            lead: `${actor} さんが、あなたを ${PRODUCT.name} のチームに招待しました。`,
          }
        : { subject: `${actor} invited you to a team`, lead: `${actor} invited you to a team on ${PRODUCT.name}.` }
    case 'notify.mention':
      return ja
        ? {
            subject: `${who}が「${title}」であなたをメンションしました`,
            lead: `${who}が「${title}」であなたをメンションしました。`,
          }
        : { subject: `${who} mentioned you in "${title}"`, lead: `${who} mentioned you in "${title}".` }
    case 'notify.reply':
      return ja
        ? {
            subject: `「${title}」のコメントに返信がありました`,
            lead: `${who}が「${title}」のあなたのコメントに返信しました。`,
          }
        : { subject: `New reply in "${title}"`, lead: `${who} replied to your comment in "${title}".` }
    case 'notify.approval':
      return ja
        ? { subject: `「${title}」で承認を頼まれています`, lead: `${who}が「${title}」の変更の承認を頼んでいます。` }
        : { subject: `Approval requested in "${title}"`, lead: `${who} asked you to approve a change in "${title}".` }
    case 'notify.question':
      return ja
        ? { subject: `「${title}」に質問が届きました`, lead: `${who}が「${title}」で質問しています。` }
        : { subject: `A question in "${title}"`, lead: `${who} asked a question in "${title}".` }
    case 'notify.comment':
      return ja
        ? { subject: `「${title}」に新しいコメントがありました`, lead: `${who}が「${title}」にコメントしました。` }
        : { subject: `New comment in "${title}"`, lead: `${who} commented on "${title}".` }
  }
}

/** 絶対 URL を、当方の形の https / http の URL としてだけ受ける（ほかは使わない）。 */
function safeUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('mail link must be http(s)')
  if (url.username !== '' || url.password !== '') throw new Error('mail link must not carry credentials')
  return url.toString()
}

export function renderMail(input: MailRenderInput): RenderedMail {
  const w = WORDS[input.locale]
  const isInvite = MAIL_TEMPLATES[input.template].kind === 'invite'
  const actor = cleanUserText(input.actorName, NAME_MAX) ?? w.someone
  const title = isInvite ? '' : (cleanUserText(input.title, TITLE_MAX) ?? w.untitled)
  const kindWord = input.artifactKind ? KIND_WORD[input.locale][input.artifactKind] : w.item
  const line = lines(input, actor, title, kindWord)
  const openUrl = safeUrl(input.openUrl)
  const unsubscribeUrl = safeUrl(input.unsubscribeUrl)
  const footer = isInvite ? w.footerInvite : w.footerNotify

  // 題は1行（cleanUserText が改行を消してある）。Cloudflare の上限 998 字より十分短い。
  const subject = Array.from(line.subject).slice(0, 200).join('')

  const text = [
    line.lead,
    '',
    `${w.open}: ${openUrl}`,
    '',
    '—',
    footer,
    `${w.unsubscribe}: ${unsubscribeUrl}`,
    w.sentBy,
  ].join('\n')

  const e = escapeHtml
  const html = `<!doctype html>
<html lang="${input.locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#0d0d0d;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Hiragino Sans','Noto Sans JP',sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:40px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;">
<tr><td style="font-size:15px;font-weight:600;padding-bottom:32px;">${e(PRODUCT.name)}</td></tr>
<tr><td style="font-size:17px;line-height:1.6;padding-bottom:28px;">${e(line.lead)}</td></tr>
<tr><td style="padding-bottom:40px;"><a href="${e(openUrl)}" style="display:inline-block;background:#0d0d0d;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 24px;border-radius:999px;">${e(w.open)}</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#5d5d5d;">${e(footer)}<br><a href="${e(unsubscribeUrl)}" style="color:#5d5d5d;">${e(w.unsubscribe)}</a><br>${e(w.sentBy)}</td></tr>
</table></td></tr></table>
</body></html>`

  return { subject, text, html }
}
