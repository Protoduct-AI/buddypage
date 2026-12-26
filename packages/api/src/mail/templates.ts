// メールのひな形（TM-1。SPEC v08 6.1）。10 の言語（SPEC_i18n_v01 4.5 M4。文は locales/<印>.ts）、文字だけと HTML。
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
// - 訳の文（locales/）も同じ決まりの中: 利用者の文字は置き場所の印に入れるだけで、文の全体を HTML として逃がす。
//   訳にリンク・`<`・`>`・見えない文字を入れない（mail/locales.test.ts が 9.2 の決まりで見る）。
// - 見た目は、ほぼ白と黒、黒地に白文字のボタン、丸み（見た目 C）。書体は端末の標準のゴシック。

import { PRODUCT } from '@app/shared'
import { type MailLocale, fillText } from './locale'
import { MAIL_TEXTS, type MailTextKey, type MailTexts } from './locales'

export { MAIL_LOCALES, type MailLocale } from './locale'

/** 文書などの種類（題の代わりに出す言葉）。 */
export type MailArtifactKind = 'doc' | 'board' | 'page' | 'sheet' | 'slides'

export const MAIL_TEMPLATES = {
  /** 文書などに招かれた（TM-2）。 */
  'invite.artifact': { kind: 'invite', category: 'invite' },
  /** 組織に招かれた（TM-2）。 */
  'invite.org': { kind: 'invite', category: 'invite' },
  /** 共有のプロジェクトに招かれた（SPEC_projects 5.6。T3b）。題にプロジェクトの名前は入れない（組織への招待と同じ）。 */
  'invite.project': { kind: 'invite', category: 'invite' },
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

type Line = { subject: string; lead: string }

function lines(texts: MailTexts, template: MailTemplate, vars: Record<string, string>): Line {
  return {
    subject: fillText(texts[`${template}.subject` as MailTextKey], vars),
    lead: fillText(texts[`${template}.lead` as MailTextKey], vars),
  }
}

/** ひな形に入れる値（題・名前は、もう cleanUserText を通したもの）。 */
function varsFor(texts: MailTexts, input: MailRenderInput, actor: string, title: string): Record<string, string> {
  const person = fillText(texts.person, { actor })
  // 通知の「だれが」。人は名前（日本語は「名前 さん」）、エージェントは「エージェント」（TM-3）。
  const who = input.actorIsAgent ? texts.agent : person
  const kind = input.artifactKind ? texts[`kind.${input.artifactKind}`] : texts.item
  return { who, actor, title, kind, product: PRODUCT.name }
}

/** 絶対 URL を、当方の形の https / http の URL としてだけ受ける（ほかは使わない）。 */
function safeUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('mail link must be http(s)')
  if (url.username !== '' || url.password !== '') throw new Error('mail link must not carry credentials')
  return url.toString()
}

export function renderMail(input: MailRenderInput): RenderedMail {
  // 知らない言語は英語（呼ぶ側が mailLocaleOf で確かめてある。ここは型の外の値への守り）。
  const w = MAIL_TEXTS[input.locale] ?? MAIL_TEXTS.en
  const isInvite = MAIL_TEMPLATES[input.template].kind === 'invite'
  const actor = cleanUserText(input.actorName, NAME_MAX) ?? w.someone
  const title = isInvite ? '' : (cleanUserText(input.title, TITLE_MAX) ?? w.untitled)
  const line = lines(w, input.template, varsFor(w, input, actor, title))
  const openUrl = safeUrl(input.openUrl)
  const unsubscribeUrl = safeUrl(input.unsubscribeUrl)
  const footer = isInvite ? w.footerInvite : w.footerNotify
  const sentBy = fillText(w.sentBy, { product: PRODUCT.name })
  const lang = MAIL_TEXTS[input.locale] ? input.locale : 'en'

  // 招待で英語でないとき、英語の1行（だれから・開くリンク）を添える（M3。相手の言語は分からないため）。
  // 名前は、英語の決まった言葉（Another user）に替わることがある。
  let english: string | null = null
  if (isInvite && lang !== 'en') {
    const en = MAIL_TEXTS.en
    const enActor = cleanUserText(input.actorName, NAME_MAX) ?? en.someone
    english = lines(en, input.template, varsFor(en, input, enActor, '')).lead
  }

  // 題は1行（cleanUserText が改行を消してある）。Cloudflare の上限 998 字より十分短い。
  const subject = Array.from(line.subject).slice(0, 200).join('')

  const text = [
    line.lead,
    '',
    `${w.open}: ${openUrl}`,
    ...(english ? ['', `${english} ${MAIL_TEXTS.en.open}: ${openUrl}`] : []),
    '',
    '—',
    footer,
    `${w.unsubscribe}: ${unsubscribeUrl}`,
    sentBy,
  ].join('\n')

  const e = escapeHtml
  const englishRow = english
    ? `\n<tr><td lang="en" style="font-size:14px;line-height:1.6;color:#5d5d5d;padding-bottom:40px;">${e(english)} <a href="${e(openUrl)}" style="color:#5d5d5d;">${e(MAIL_TEXTS.en.open)}</a></td></tr>`
    : ''
  const html = `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#0d0d0d;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Hiragino Sans','PingFang SC','Microsoft YaHei','Malgun Gothic','Noto Sans JP','Noto Sans',sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:40px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;">
<tr><td style="font-size:15px;font-weight:600;padding-bottom:32px;">${e(PRODUCT.name)}</td></tr>
<tr><td style="font-size:17px;line-height:1.6;padding-bottom:28px;">${e(line.lead)}</td></tr>
<tr><td style="padding-bottom:40px;"><a href="${e(openUrl)}" style="display:inline-block;background:#0d0d0d;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 24px;border-radius:999px;">${e(w.open)}</a></td></tr>${englishRow}
<tr><td style="font-size:13px;line-height:1.6;color:#5d5d5d;">${e(footer)}<br><a href="${e(unsubscribeUrl)}" style="color:#5d5d5d;">${e(w.unsubscribe)}</a><br>${e(sentBy)}</td></tr>
</table></td></tr></table>
</body></html>`

  return { subject, text, html }
}
