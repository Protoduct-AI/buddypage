// 組織の管理者の設定を読む、ただ1つの場所（TC-3）。形と意味は @app/shared の org-settings.ts。
//
// - 表 `orgs` の設定の列を読むのは、ここと、ここが出す SQL のかけらだけ。経路・道具・判定は、ここを通す
//   （列の名前を、ほかのファイルに書かない。scope-table.test.ts の隣の org-settings.test.ts がソースを見張る）。
// - 読めない値は、閉じる側に倒す: 1 でない旗は「切」、'members' でない招く決まりは「管理者だけ」、
//   JSON の並びとして読めないドメインの欄は「だれも招けない」。
// - SQL のかけらは、判定（access.ts）と同じ答えになるように書く。旗は「= 1」で比べる（NULL・文字は切）。
//
// 外部共有（`external_sharing_enabled`）は前からある列で、判定・共有の経路が直に読んでいる所が残る
// （T1-6a。動きは変えない）。新しい設定は、全部ここを通す。

import {
  DEFAULT_ORG_SETTINGS,
  type InvitePolicy,
  MAX_INVITE_DOMAINS,
  type OrgSettings,
  emailDomain,
  normalizeDomain,
  normalizeReportContact,
  reportContactHref,
} from '@app/shared'
import { type SQL, sql } from 'drizzle-orm'
import { orgs } from '../db/schema'

/** 判定が使う、オンオフの設定。 */
export type OrgFlag = 'publicLinks' | 'pages' | 'agents'

/** 旗の列（SQL のかけらで使う名前）。 */
const FLAG_COLUMN: Record<OrgFlag, string> = {
  publicLinks: 'public_links_enabled',
  pages: 'pages_enabled',
  agents: 'agents_enabled',
}

/** `select` に足す列（組織の設定の全部）。結果を `readOrgSettings` に渡す。 */
export const orgSettingsColumns = {
  externalSharingEnabled: orgs.externalSharingEnabled,
  publicLinksEnabled: sql<unknown>`"orgs"."public_links_enabled"`.as('org_public_links_enabled'),
  pagesEnabled: sql<unknown>`"orgs"."pages_enabled"`.as('org_pages_enabled'),
  agentsEnabled: sql<unknown>`"orgs"."agents_enabled"`.as('org_agents_enabled'),
  invitePolicy: sql<unknown>`"orgs"."invite_policy"`.as('org_invite_policy'),
  inviteDomains: sql<unknown>`"orgs"."invite_domains"`.as('org_invite_domains'),
  reportContact: sql<unknown>`"orgs"."report_contact"`.as('org_report_contact'),
}

/** 判定の材料に入れる列（旗だけ）。 */
export const orgFlagColumns = {
  publicLinksEnabled: orgSettingsColumns.publicLinksEnabled,
  pagesEnabled: orgSettingsColumns.pagesEnabled,
  agentsEnabled: orgSettingsColumns.agentsEnabled,
}

export interface OrgSettingsRow {
  externalSharingEnabled: unknown
  publicLinksEnabled: unknown
  pagesEnabled: unknown
  agentsEnabled: unknown
  invitePolicy: unknown
  inviteDomains: unknown
  reportContact: unknown
}

/** 旗を読む（1 か true だけがオン）。 */
export const flagOn = (value: unknown): boolean => value === 1 || value === true

/** 招く決まりを読む。 */
export const readInvitePolicy = (value: unknown): InvitePolicy => (value === 'members' ? 'members' : 'admins')

/**
 * ドメインの欄を読む。空（NULL）は制限なし（`[]`）。読めない値は null（「だれも招けない」として扱う）。
 */
export function readInviteDomains(value: unknown): string[] | null {
  if (value === null || value === undefined) return []
  if (typeof value !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_INVITE_DOMAINS) return null
  const out: string[] = []
  for (const item of parsed) {
    if (typeof item !== 'string' || normalizeDomain(item) !== item) return null
    out.push(item)
  }
  return out
}

/** 組織の設定の全部（画面・設定の経路用）。読めないドメインの欄は、空の並びではなく `inviteDomainsBroken` で知らせる。 */
export function readOrgSettings(row: OrgSettingsRow): OrgSettings & { inviteDomainsBroken: boolean } {
  const domains = readInviteDomains(row.inviteDomains)
  const contact = typeof row.reportContact === 'string' ? normalizeReportContact(row.reportContact) : null
  return {
    externalSharing: flagOn(row.externalSharingEnabled),
    publicLinks: flagOn(row.publicLinksEnabled),
    pages: flagOn(row.pagesEnabled),
    agents: flagOn(row.agentsEnabled),
    invitePolicy: readInvitePolicy(row.invitePolicy),
    inviteDomains: domains ?? [],
    reportContact: contact ?? null,
    inviteDomainsBroken: domains === null,
  }
}

/** 保存する値（列の形）。`inviteDomains` の空は NULL にする。 */
export function settingsToColumns(s: OrgSettings) {
  return {
    externalSharingEnabled: s.externalSharing,
    publicLinksEnabled: s.publicLinks,
    pagesEnabled: s.pages,
    agentsEnabled: s.agents,
    invitePolicy: s.invitePolicy,
    inviteDomains: s.inviteDomains.length === 0 ? null : JSON.stringify(s.inviteDomains),
    reportContact: s.reportContact,
  }
}

/**
 * このメールを、この組織の設定で招けるか（JS。ドメインの欄を読んだ値で）。読めない欄（null）は断る。
 */
export function inviteEmailAllowed(domains: readonly string[] | null, email: string): boolean {
  if (domains === null) return false
  if (domains.length === 0) return true
  const d = emailDomain(email)
  return d !== null && domains.includes(d)
}

// ---------------------------------------------------------------------------------------------
// SQL のかけら（書く文・一覧の条件に入れる。読んでから書く、をしない）
// ---------------------------------------------------------------------------------------------

/** 「この組織で、この旗がオン」。`orgIdSql` は組織の ID の値か列（例 `"artifacts"."org_id"`）。 */
export function orgFlagOnSql(orgIdSql: SQL | string, flag: OrgFlag): SQL {
  return sql`EXISTS (SELECT 1 FROM "orgs" sf WHERE sf."id" = ${orgIdSql} AND sf.${sql.identifier(FLAG_COLUMN[flag])} = 1)`
}

/** 「この組織は、メンバーにも組織への招待を許す」。 */
export function membersMayInviteSql(orgIdSql: SQL | string): SQL {
  return sql`EXISTS (SELECT 1 FROM "orgs" sp WHERE sp."id" = ${orgIdSql} AND sp."invite_policy" = 'members')`
}

/**
 * 「このドメイン（整えた小文字の値）を、この組織は招ける」。制限なし（NULL）は真。読めない欄は偽。
 * `domainSql` は、JS で整えた値（文字）か、SQL の式（利用者のメールから取り出したもの）。
 * 並びの要素は文字で、整えた形のまま保存してある（経路が整えてから書く）。
 */
export function inviteDomainOkSql(orgIdSql: SQL | string, domainSql: SQL | string | null): SQL {
  return sql`EXISTS (
    SELECT 1 FROM "orgs" sd WHERE sd."id" = ${orgIdSql} AND (
      sd."invite_domains" IS NULL
      OR (CASE WHEN json_valid(sd."invite_domains") AND json_type(sd."invite_domains") = 'array' THEN (
        EXISTS (SELECT 1 FROM json_each(sd."invite_domains") AS dd WHERE dd."type" = 'text' AND dd."value" = ${domainSql})
      ) ELSE 0 END) = 1
    )
  )`
}

/**
 * メールのドメイン（SQL。最後の `@` の後ろを小文字に）。`@` が無い・空なら NULL（制限のある組織では招けない側）。
 * SQLite の lower() は ASCII だけだが、許すドメインは ASCII だけなので、ASCII でない字のドメインは断る側に倒れる。
 */
/**
 * 利用者のメールのドメイン（SQL。最後の `@` の後ろを小文字に）。メールが無い・`@` が無いときは NULL
 * （制限のある組織では、招けない側になる）。
 */
export function emailDomainSql(emailSql: SQL): SQL {
  return sql`(CASE WHEN ${emailSql} IS NULL OR instr(${emailSql}, '@') = 0 THEN NULL
      ELSE lower(substr(${emailSql}, length(rtrim(${emailSql}, replace(${emailSql}, '@', ''))) + 1)) END)`
}

/** 利用者のメールのドメイン（下の `emailDomainSql` と同じ取り出し方）。 */
export function userEmailDomainSql(userIdSql: SQL | string): SQL {
  // 最後の `@` の位置: `@` を全部消した長さとの差から数えずに、rtrim で後ろの `@` でない字を落として求める。
  return sql`(SELECT CASE WHEN eu."email" IS NULL OR instr(eu."email", '@') = 0 THEN NULL
      ELSE lower(substr(eu."email", length(rtrim(eu."email", replace(eu."email", '@', ''))) + 1)) END
    FROM "users" eu WHERE eu."id" = ${userIdSql})`
}

/** 組織の通報の宛先（SQL の式。公開の経路が、リンクの材料と一緒に読む）。 */
export const reportContactOfOrgSql = (orgIdSql: SQL | string): SQL =>
  sql`(SELECT rc."report_contact" FROM "orgs" rc WHERE rc."id" = ${orgIdSql})`

/**
 * 組織を新しく作るときの、設定の列（INSERT … SELECT の並び。表の既定と同じ値）。列の並びは表の定義の順。
 */
export function defaultSettingsSelect() {
  return {
    publicLinksEnabled: sql<boolean>`1`.as('public_links_enabled'),
    pagesEnabled: sql<boolean>`1`.as('pages_enabled'),
    agentsEnabled: sql<boolean>`1`.as('agents_enabled'),
    invitePolicy: sql<string>`'admins'`.as('invite_policy'),
    inviteDomains: sql<null>`NULL`.as('invite_domains'),
    reportContact: sql<null>`NULL`.as('report_contact'),
  }
}

/** 保存してある通報の宛先を、リンクの先にする（公開の画面。TC-3・A4）。読めない・空なら null。 */
export function reportHrefOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const contact = normalizeReportContact(value)
  return contact ? reportContactHref(contact) : null
}

/**
 * 書く文の条件: 設定の列が、`row`（読んだ値）のときのまま（読んでから書くまでに、ほかの管理者が変えていない）。
 * `row` は `orgSettingsColumns` で読んだもの。
 */
export function unchangedSinceSql(row: OrgSettingsRow): SQL {
  const raw = (v: unknown) =>
    typeof v === 'boolean' ? (v ? 1 : 0) : ((v as string | number | null | undefined) ?? null)
  return sql`("orgs"."external_sharing_enabled" IS ${raw(row.externalSharingEnabled)}
    AND "orgs"."public_links_enabled" IS ${raw(row.publicLinksEnabled)}
    AND "orgs"."pages_enabled" IS ${raw(row.pagesEnabled)}
    AND "orgs"."agents_enabled" IS ${raw(row.agentsEnabled)}
    AND "orgs"."invite_policy" IS ${raw(row.invitePolicy)}
    AND "orgs"."invite_domains" IS ${raw(row.inviteDomains)}
    AND "orgs"."report_contact" IS ${raw(row.reportContact)})`
}

export { DEFAULT_ORG_SETTINGS }
