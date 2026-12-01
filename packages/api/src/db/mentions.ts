// メンション（T2b-7。SPEC v08 3章の T2b-7 の行）の芯: 候補、名前、ID の確かめ、知らせ。
// 経路は routes/mentions.ts とコメントの経路、道具は mcp/tools/doc-core.ts とコメントの道具が使う。
//
// 決まり:
// - **候補は、その文書を今見られる人だけ**（本文は `artifact.read`、コメントは `comment.read` の役割。権限の判定は
//   authz の roomAccess を通す。自分で共有の表を読んで決めない）。見られない人は、候補にも名前にも出ない。
//   候補を集める元（持ち主、生きている「その人あて」の共有、組織の全員あての共有があれば組織のメンバー）は、判定に
//   通す前の下ごしらえにすぎない。判定に通らなければ出さない。
// - **出すのは ID と表示名だけ**（メールは出さない。表示名が無ければ null。画面は「利用者」と出す。SPEC v03 6.1）。
// - **メンションで共有は広がらない。** ここは共有の表を読むだけで、書かない。見られない人の ID は、書く道で断る
//   （`unknownMentions`）。部屋をすり抜けて書かれたチップ（部屋は形だけを見る）は、名前も知らせも出ない。
// - 知らせ（T2b-1 の表）: 本文は (人, 文書) で読んでいない知らせを1つにまとめ（時刻を進める）、コメントはコメントごと。
//   **自分あてには出さない。** 知らせには中身を入れない（種類・文書・スレッド・コメントの ID と時刻だけ）。読むときにも、
//   今の権限で絞る（db/notifications.ts の visibleNotices）。
// - 出来事 `mention.added`（`{ people, in, thread_id?, comment_id? }`。名前は入れない）を、その文書の出来事に足す
//   （待っているエージェントが、get_events で知れるように。TC-6a）。

import { mentionedPeople, parseMarkdown } from '@app/editor'
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { roomAccess } from '../authz'
import { batchAll } from '../lib/d1'
import type { ActorColumns } from './actor'
import { appendEventStatement, displayName } from './comments'
import { trimStatement } from './notifications'
import { artifacts, notifications, orgMembers, shares, users } from './schema'

/** 本文のメンションは `artifact.read`、コメントのメンションは `comment.read` の役割の人だけ。 */
export type MentionPlace = 'body' | 'comment'

export const MENTION_LIMITS = {
  /** 候補を集める元の数の上限（判定に通す前）。 */
  candidatesMax: 500,
  /** 候補として返す数。 */
  suggestMax: 8,
  /** 1回の書き込みで知らせる人の数の上限（越える分は知らせない。書き込みは止めない）。 */
  notifyMax: 50,
  /** 名前を引く ID の数の上限（1回）。 */
  namesMax: 200,
  /** 探す言葉の長さ。 */
  queryMax: 40,
  /**
   * 本文の知らせの時刻を進めない間（ミリ秒）。同じ (人, 文書) の読んでいない知らせは1つにまとめ、この間より前のものだけ
   * 時刻を進める（何度も知らせ直して、一覧の上に出し続けられないように。レビュー1の軽2）。
   */
  bodyRepeatMs: 10 * 60 * 1000,
} as const

export const MENTION_NOTICE = {
  body: 'mention.body',
  comment: 'mention.comment',
} as const

export const MENTION_EVENT = 'mention.added'

export interface MentionPerson {
  id: string
  /** 表示名（無ければ null）。メールは出さない。 */
  name: string | null
}

const canIn = (place: MentionPlace) => (a: { canComment: boolean } | undefined) =>
  a !== undefined && (place === 'body' || a.canComment)

/** その人たちのうち、その文書を今見られる人（place の役割で）。答えは ID → 表示名。 */
export async function viewersAmong(
  db: DrizzleD1Database,
  artifactId: string,
  ids: readonly string[],
  place: MentionPlace,
  now: number,
): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)].slice(0, MENTION_LIMITS.namesMax)
  if (unique.length === 0) return new Map()
  const access = await roomAccess(db, artifactId, unique, now)
  const ok = canIn(place)
  const out = new Map<string, string | null>()
  for (const id of unique) {
    const a = access.get(id)
    if (ok(a)) out.set(id, displayName(a!.name))
  }
  return out
}

/**
 * 候補（`@` の後に打った言葉 `query` を、表示名に含む人。空なら頭から）。呼んだ人は除く。
 * 元を集めてから、権限の判定に通す。返すのは ID と表示名だけ。
 */
export async function mentionCandidates(
  db: DrizzleD1Database,
  input: { artifactId: string; callerId: string; query: string; place: MentionPlace; now: number },
): Promise<MentionPerson[]> {
  const { artifactId, now } = input
  const query = input.query.trim().slice(0, MENTION_LIMITS.queryMax)
  const [art] = await db
    .select({ ownerId: artifacts.ownerId, orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!art) return []
  const live = and(
    eq(shares.artifactId, artifactId),
    isNull(shares.revokedAt),
    isNull(shares.pinnedVersion),
    sql`(${shares.expiresAt} IS NULL OR ${shares.expiresAt} > ${now})`,
    inArray(shares.subjectType, ['user', 'org']),
  )
  const shareRows = await db.select({ type: shares.subjectType, subjectId: shares.subjectId }).from(shares).where(live)
  const named = shareRows.flatMap((r) => (r.type === 'user' && r.subjectId ? [r.subjectId] : []))
  const orgWide = shareRows.some((r) => r.type === 'org' && r.subjectId === art.orgId)
  // 名前で絞る（LIKE の記号は逃がす）。名前の無い人は、言葉が空のときだけ候補に入る。
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const nameIs = query === '' ? undefined : sql`${users.name} LIKE ${pattern} ESCAPE '\\'`
  const members = orgWide
    ? (
        await db
          .select({ userId: orgMembers.userId })
          .from(orgMembers)
          .innerJoin(users, eq(users.id, orgMembers.userId))
          .where(
            and(
              eq(orgMembers.orgId, art.orgId),
              isNull(orgMembers.removedAt),
              inArray(orgMembers.role, ['member', 'admin', 'owner']),
              nameIs,
            ),
          )
          .orderBy(users.name, orgMembers.userId)
          .limit(MENTION_LIMITS.candidatesMax)
      ).map((r) => r.userId)
    : []
  const everyone = [...new Set([art.ownerId, ...named, ...members])]
    .filter((id) => id !== input.callerId)
    .slice(0, MENTION_LIMITS.candidatesMax)
  if (everyone.length === 0) return []
  const access = await roomAccess(db, artifactId, everyone, now)
  const ok = canIn(input.place)
  const q = query.toLocaleLowerCase()
  const out: MentionPerson[] = []
  for (const id of everyone) {
    const a = access.get(id)
    if (!ok(a)) continue
    const name = displayName(a!.name)
    if (q !== '' && !(name ?? '').toLocaleLowerCase().includes(q)) continue
    out.push({ id, name })
  }
  // 名前の順（名前の無い人は後ろ）。同じ名前は ID の順。
  out.sort((a, b) =>
    a.name === b.name
      ? a.id.localeCompare(b.id)
      : a.name === null
        ? 1
        : b.name === null
          ? -1
          : a.name.localeCompare(b.name, 'ja'),
  )
  return out.slice(0, MENTION_LIMITS.suggestMax)
}

/**
 * 書こうとしているメンションのうち、断るべき ID（その文書を今見られない人。形の合わない ID も）。空なら書いてよい。
 * `keep` は、前からそこにあったメンション（共有を外された人のチップを、書き直しで消さずに残せるように。新しく足す
 * のではないので、断らない）。
 */
export async function unknownMentions(
  db: DrizzleD1Database,
  input: { artifactId: string; people: readonly string[]; place: MentionPlace; now: number; keep?: readonly string[] },
): Promise<string[]> {
  const keep = new Set(input.keep ?? [])
  const added = [...new Set(input.people)].filter((id) => !keep.has(id))
  if (added.length === 0) return []
  if (added.length > MENTION_LIMITS.namesMax) return added
  const viewers = await viewersAmong(db, input.artifactId, added, input.place, input.now)
  return added.filter((id) => !viewers.has(id))
}

/**
 * メンションの知らせと出来事を書く（書き込みが入った後に呼ぶ）。知らせるのは、今その文書を見られる人（place の役割で）
 * のうち、自分でない人。返すのは、知らせた人の ID。失敗しても、元の書き込みは取り消さない（呼ぶ側が記録だけする）。
 */
export async function notifyMentions(
  db: DrizzleD1Database,
  input: {
    artifactId: string
    actor: ActorColumns
    people: readonly string[]
    place: MentionPlace
    now: number
    threadId?: string
    commentId?: string
  },
): Promise<string[]> {
  const self = input.actor.requestedBy ?? input.actor.actorUserId
  const wanted = [...new Set(input.people)].filter((id) => id !== self && id !== input.actor.actorUserId)
  if (wanted.length === 0) return []
  const viewers = await viewersAmong(
    db,
    input.artifactId,
    wanted.slice(0, MENTION_LIMITS.notifyMax),
    input.place,
    input.now,
  )
  const to = wanted.filter((id) => viewers.has(id)).slice(0, MENTION_LIMITS.notifyMax)
  if (to.length === 0) return []
  const type = input.place === 'body' ? MENTION_NOTICE.body : MENTION_NOTICE.comment
  const stmts = []
  for (const recipientId of to) {
    if (input.place === 'body') {
      // 読んでいない本文の知らせがあれば、時刻を進めるだけ（同じ文書で何度メンションされても1つ）。
      stmts.push(
        db
          .update(notifications)
          .set({ createdAt: input.now, actorUserId: input.actor.actorUserId })
          .where(
            and(
              eq(notifications.recipientId, recipientId),
              eq(notifications.type, type),
              eq(notifications.artifactId, input.artifactId),
              isNull(notifications.readAt),
              lt(notifications.createdAt, input.now - MENTION_LIMITS.bodyRepeatMs),
            ),
          ),
        db.insert(notifications).select(
          db
            .select({
              id: sql<string>`${crypto.randomUUID()}`.as('id'),
              recipientId: sql<string>`${recipientId}`.as('recipient_id'),
              type: sql<string>`${type}`.as('type'),
              actorUserId: sql<string | null>`${input.actor.actorUserId}`.as('actor_user_id'),
              artifactId: sql<string | null>`${input.artifactId}`.as('artifact_id'),
              threadId: sql<string | null>`NULL`.as('thread_id'),
              commentId: sql<string | null>`NULL`.as('comment_id'),
              snippet: sql<string | null>`NULL`.as('snippet'),
              readAt: sql<number | null>`NULL`.as('read_at'),
              createdAt: sql<number>`${input.now}`.as('created_at'),
              approvalId: sql<string | null>`NULL`.as('approval_id'),
              questionId: sql<string | null>`NULL`.as('question_id'),
            })
            .from(artifacts)
            .where(
              and(
                eq(artifacts.id, input.artifactId),
                sql`NOT EXISTS (SELECT 1 FROM ${notifications} WHERE ${notifications.recipientId} = ${recipientId}
                  AND ${notifications.type} = ${type} AND ${notifications.artifactId} = ${input.artifactId}
                  AND ${notifications.readAt} IS NULL)`,
              ),
            ),
        ),
      )
    } else {
      stmts.push(
        db.insert(notifications).values({
          recipientId,
          type,
          actorUserId: input.actor.actorUserId,
          artifactId: input.artifactId,
          threadId: input.threadId ?? null,
          commentId: input.commentId ?? null,
          createdAt: input.now,
        }),
      )
    }
  }
  stmts.push(trimStatement(db, inArray(notifications.recipientId, to)))
  stmts.push(
    appendEventStatement(db, {
      artifactId: input.artifactId,
      type: MENTION_EVENT,
      payload: {
        people: to,
        in: input.place,
        ...(input.threadId ? { thread_id: input.threadId } : {}),
        ...(input.commentId ? { comment_id: input.commentId } : {}),
      },
      actor: input.actor,
    }),
  )
  await batchAll(db, stmts as never)
  return to
}

// ---------------------------------------------------------------------------------------------
// コメントの本文の中のメンション（素の文字の中の `@[名前](person:ID)`）
// ---------------------------------------------------------------------------------------------

/** コメントの本文の中のメンションの形。名前の部分は使わない（`]` と `\` は逃がしてあることがある）。 */
const COMMENT_MENTION = /@\[((?:\\.|[^\]\\\n]){0,200})\]\(person:([A-Za-z0-9_-]{1,64})\)/g

/** コメントの本文の中のメンションの人の ID（重なりなし。順のまま）。 */
export function commentMentions(body: string): string[] {
  const out = new Set<string>()
  for (const m of body.matchAll(COMMENT_MENTION)) out.add(m[2]!)
  return [...out]
}

/**
 * 保存する形にする: メンションの名前を空にする（`@[](person:ID)`）。**名前を表に残さない**（共有を外された人の名前が、
 * コメントと出来事に残らないように）。名前は読むときに、今見られる人の分だけ入れる（`labelCommentMentions`）。
 */
export function stripCommentMentionNames(body: string): string {
  return body.replace(COMMENT_MENTION, (_all, _name, id: string) => `@[](person:${id})`)
}

/**
 * 読む形にする: 名前を入れる。見られない人は `hidden`、表示名の無い人は `unnamed`。名前の中の `]` と `\` は逃がす。
 */
export function labelCommentMentions(
  body: string,
  names: ReadonlyMap<string, string | null>,
  hidden: string,
  unnamed = 'person',
): string {
  return body.replace(COMMENT_MENTION, (_all, _name, id: string) => {
    const label = names.has(id) ? (names.get(id) ?? unnamed) : hidden
    return `@[${label.replace(/[\]\\]/g, '\\$&').replace(/\s+/g, ' ')}](person:${id})`
  })
}

/** 道具とエージェントに見せる、名前を出せない人の言葉。 */
export const HIDDEN_PERSON_LABEL = '(hidden)'

// ---------------------------------------------------------------------------------------------
// 文書の書き込み（doc_edit の操作）の中のメンション
// ---------------------------------------------------------------------------------------------

/**
 * 操作の Markdown（`replace_block`・`insert_after` の `markdown`）の中のメンションの人の ID。読めない Markdown は数えない
 * （部屋が断る）。`replace_text` の文字は素の文字なので、チップにならない。
 */
export function opsMentionPeople(ops: readonly { op: string; markdown?: string }[]): string[] {
  const out = new Set<string>()
  for (const op of ops) {
    if (typeof op.markdown !== 'string' || !op.markdown.includes('person:')) continue
    try {
      for (const id of mentionedPeople(parseMarkdown(op.markdown))) out.add(id)
    } catch {
      // 読めない Markdown は、部屋が断る。
    }
  }
  return [...out]
}
