// 組織ごとの管理者の設定（TC-3。SPEC v08 の C10、2b 章の A4）。画面と API が同じ形と検めを使う。
//
// 値の意味（どれも、切るとその場で効く。入れ直すと戻る。消すものは無い）:
//   externalSharing  組織の外の人（ゲスト）と公開リンク。前からある（T1-6a）。
//   publicLinks      公開リンク。切ると、今ある公開リンクが止まり、新しく作れない。
//   pages            ページの種類（人のコードが動く）。切ると、新しく作れず、ページの公開リンクが止まる。
//                    今あるページは、役割のある人が今までどおり開ける・書き出せる。
//   agents           エージェント（API キーと、つないだ MCP）。切ると、この組織の文書などに、鍵でも MCP でも届かない
//                    （判定と一覧の両方で）。鍵そのものは消さない。
//   invitePolicy     だれが組織に人を招けるか。'admins'（管理者だけ。前からの決まり）か 'members'（メンバーも。
//                    メンバーが招けるのは member まで）。
//   inviteDomains    招ける相手のメールのドメイン。空なら制限なし。メールでの招待（組織・文書の両方）と、
//                    組織の外の人への指名の共有に効く。
//   reportContact    公開の画面に出す「通報の宛先」（https の URL か、メール）。空なら出さない（主に OSS 版。A4）。

export const INVITE_POLICIES = ['admins', 'members'] as const
export type InvitePolicy = (typeof INVITE_POLICIES)[number]

export interface OrgSettings {
  externalSharing: boolean
  publicLinks: boolean
  pages: boolean
  agents: boolean
  invitePolicy: InvitePolicy
  inviteDomains: string[]
  reportContact: string | null
}

/** 移行の前の組織と同じ動き（全部オン、招くのは管理者だけ、制限なし）。 */
export const DEFAULT_ORG_SETTINGS: Readonly<OrgSettings> = Object.freeze({
  externalSharing: true,
  publicLinks: true,
  pages: true,
  agents: true,
  invitePolicy: 'admins',
  inviteDomains: [],
  reportContact: null,
})

export const ORG_SETTING_KEYS = [
  'externalSharing',
  'publicLinks',
  'pages',
  'agents',
  'invitePolicy',
  'inviteDomains',
  'reportContact',
] as const satisfies readonly (keyof OrgSettings)[]
export type OrgSettingKey = (typeof ORG_SETTING_KEYS)[number]

/** 招ける相手のドメインの数の上限。 */
export const MAX_INVITE_DOMAINS = 20
/** 通報の宛先の長さの上限。 */
export const MAX_REPORT_CONTACT_CHARS = 300

export const isInvitePolicy = (value: unknown): value is InvitePolicy => value === 'admins' || value === 'members'

/**
 * ドメインの形（小文字の ASCII。`example.com`、`mail.example.co.jp`）。国際化ドメインは、punycode（`xn--`）で書く。
 * 先頭の `@` は外してから渡す。
 */
const DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/

/** 1つのドメインを整える（空白を外し、小文字に、先頭の `@` を外す）。形が合わなければ null。 */
export function normalizeDomain(value: string): string | null {
  const d = value.trim().toLowerCase().replace(/^@/, '')
  return DOMAIN_RE.test(d) ? d : null
}

/** メールのドメイン（最後の `@` の後ろ、小文字）。形が合わなければ null。 */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@')
  if (at < 1) return null
  return normalizeDomain(email.slice(at + 1))
}

/**
 * このメールを招けるか。ドメインが一致するときだけ（下の階層は数えない: `example.com` だけを許すと、
 * `sub.example.com` は断る。広げたいときは、両方を並べる）。
 */
export function inviteDomainAllowed(domains: readonly string[], email: string): boolean {
  if (domains.length === 0) return true
  const d = emailDomain(email)
  return d !== null && domains.includes(d)
}

const EMAIL_RE = /^[^\s@<>"'`]{1,64}@[^\s@<>"'`]{3,253}$/

/**
 * 通報の宛先を整える。`https://` で始まる URL か、メール。空・空白だけは null（出さない）。
 * 形が合わなければ undefined（断る）。`javascript:` などは、ここで落ちる。
 */
export function normalizeReportContact(value: string): string | null | undefined {
  const v = value.trim()
  if (v === '') return null
  if (v.length > MAX_REPORT_CONTACT_CHARS || /[\s<>"'`]/.test(v)) return undefined
  if (v.startsWith('https://')) {
    try {
      const url = new URL(v)
      return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === ''
        ? url.toString()
        : undefined
    } catch {
      return undefined
    }
  }
  const email = v.replace(/^mailto:/i, '')
  return EMAIL_RE.test(email) && emailDomain(email) !== null ? email : undefined
}

/** 通報の宛先の、リンクの先（メールなら `mailto:`）。整えた値を渡す。 */
export function reportContactHref(contact: string): string {
  return contact.startsWith('https://') ? contact : `mailto:${contact}`
}
