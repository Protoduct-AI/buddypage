// 出来事（T1-7b。SPEC 5.2、6.3、7.1 の `get_events`）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET /api/artifacts/:id/events?after=<連番>&limit=<数>   1つの文書・ボードの出来事を、連番の順に
//   GET /api/events?cursor=<しるし>&limit=<数>              読める文書・ボードの全部の出来事を、時刻の順に（案）
//
// 読めるのは、編集以上（`events.read`）と、その人のエージェント。閲覧・コメントの人、公開リンクの人は読めない。
//
// ほかの作業（共有、版、MCP）が使うもの:
//   appendEventStatement(db, { artifactId, type, payload, actor })  出来事を足す文。自分の書き込みと同じ batch に入れる
//   appendEventWhenStatement(db, { … }, when)                       条件（書き込みと同じ条件）が成り立つときだけ足す文
//   appendEvent(db, …)                                              1つだけ足す
//   readEvents(db, artifactId, after, limit)                        1つの文書・ボードを読む（権限は、呼ぶ側が先に確かめる）
//   readAllEvents(db, person, { cursor, limit })                    全部を読む（権限の絞り込みは、この中でする）
// 種類の名前は `<もの>.<したこと>`（例: `share.changed`、`version.created`）。中身は JSON にできる値。
// **中身に、編集の役割の人に見せてはいけないものを入れない**（出来事は、編集以上の全員が読む）。
//
// 連番は文書・ボードごと（1 から、抜けない）。文書をまたぐ通し番号は、いまの表には無い。「全部」の読み方は、
// 下の `readAllEvents` の説明のとおり（案。仕様設計に見せる）。

import { API_STATUS, apiError, htmlSlidesEnabled, SLIDES_RULES_TARGET } from '@app/shared'
import { and, eq, gt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { alias } from 'drizzle-orm/sqlite-core'
import { Hono } from 'hono'
import { type Principal, collectFacts, decideArtifact, denyResponse, visibleArtifacts } from '../authz'
import { DB_NOW_MS, displayName } from '../db/comments'
import { type ArtifactEvent, artifacts, events as eventsTable, users } from '../db/schema'
import type { AppEnv } from '../types'

/** 説明で deck の CSS に触れるのは、HTML を開けたときだけ（M2）。 */
const HTML_SLIDES_OPEN = htmlSlidesEnabled(SLIDES_RULES_TARGET)

export { type NewEvent, appendEvent, appendEventStatement, appendEventWhenStatement } from '../db/comments'

/** 1回に返す数。 */
export const EVENTS_DEFAULT_LIMIT = 100
export const EVENTS_MAX_LIMIT = 500

/**
 * 「全部」で、いまより手前の、ここまでの新しさの出来事は、まだ返さない（ミリ秒）。
 * 時刻の順で読むので、同じミリ秒の中の順や、D1 の時計のわずかなずれで、あとから手前に入る行を読み飛ばさないため。
 */
export const ALL_EVENTS_SETTLE_MS = 2000

export interface EventView {
  artifactId: string
  /** 文書・ボードごとの連番。 */
  seq: number
  type: string
  payload: unknown
  /** だれがしたか。鍵・許可の ID は出さない。 */
  actor: { kind: 'person' | 'agent' | 'system'; userId: string | null; name: string | null }
  createdAt: number
}

const eventActor = alias(users, 'event_actor')

const EVENT_COLUMNS = {
  artifactId: eventsTable.artifactId,
  seq: eventsTable.seq,
  type: eventsTable.type,
  payload: eventsTable.payload,
  actorVia: eventsTable.actorVia,
  actorUserId: eventsTable.actorUserId,
  createdAt: eventsTable.createdAt,
  actorName: sql<string | null>`${eventActor.name}`.as('actorName'),
  actorEmail: sql<string | null>`${eventActor.email}`.as('actorEmail'),
}
type EventRow = Pick<
  ArtifactEvent,
  'artifactId' | 'seq' | 'type' | 'payload' | 'actorVia' | 'actorUserId' | 'createdAt'
> & {
  actorName: string | null
  actorEmail: string | null
}

/**
 * 出来事の種類の、外に見せる名前（T2a-4）。**読む人（画面・API・MCP の get_events）に出す名前は、ここの1か所で決める。**
 * 段2a の文書の出来事は、ほかの出来事と同じ「もの.したこと」の形（`text.rescued`・`text.lost`・`ids.repaired`。
 * SPEC v05 の T2a-4 の行）。部屋は、この名前で保存する。下の表は、名前をそろえる前（T2a-3 の手元の main の間）に
 * 保存された行を、同じ名前で見せるためだけのもの（外の利用者は、まだ居ない）。
 */
const EVENT_TYPE_NAMES: Readonly<Record<string, string>> = {
  text_rescued: 'text.rescued',
  text_lost: 'text.lost',
  ids_repaired: 'ids.repaired',
}

/** 文書の出来事（部屋が残す）の意味。get_events の説明文と手引き（get_guide）が使う。 */
export const DOC_EVENT_MEANINGS: readonly (readonly [string, string])[] = [
  [
    'text.rescued',
    "a person's new text that arrived in a block an agent had just rebuilt was moved into the rebuilt block (nothing was lost)",
  ],
  [
    'text.lost',
    "a person's text could not be kept (for example the block was deleted); when it is known, the text (up to 200 " +
      'characters) is in the event so a person can put it back',
  ],
  ['ids.repaired', 'blocks that had the same ID were given new IDs; read the document again before editing'],
  [
    'mention.added',
    'people were mentioned and got a notice: "people" (person IDs, no names), "in" ("body" or "comment"), and for a ' +
      'comment "thread_id" and "comment_id"; to learn whether the person whose key you use was mentioned, compare with ' +
      'whoami',
  ],
]

/**
 * ボードの出来事（部屋が残す。T3a-3 の `board.changed`）の意味。get_events の説明文と手引き（get_guide）が使う（T3a-4）。
 */
export const BOARD_EVENT_MEANINGS: readonly (readonly [string, string])[] = [
  [
    'board.changed',
    'the board was changed by an edit request (from an agent, or from a person sending edits directly; typing in ' +
      'the app does not make this event); the event has the counts (added, edited, moved, deleted) and the ids of up to 100 ' +
      'changed elements, but no text (read the text with board_read)',
  ],
]

/**
 * スライドの出来事（部屋が残す。TL-6a の `slides.changed`。ボードの `board.changed` と同じ形）の意味。get_events の
 * 説明文と手引き（get_guide）が使う。
 */
export const SLIDES_EVENT_MEANINGS: readonly (readonly [string, string])[] = [
  [
    'slides.changed',
    'the slide deck was changed by an edit request (from an agent, or from a person sending edits directly; ' +
      'typing in the app does not make this event); the event has the counts (added, edited, moved, deleted) and the ids of up to ' +
      `100 changed slides, but no text (read the text with slides_read)${
        HTML_SLIDES_OPEN ? '; "deck": true means the theme or the deck CSS changed (the counts can all be 0 then)' : ''
      }`,
  ],
]

/**
 * シートの出来事（部屋が残す。TS-3 の `sheet.changed`。スライドの `slides.changed` と同じ形）の意味。get_events の説明文と
 * 手引き（get_guide）が使う。
 */
export const SHEET_EVENT_MEANINGS: readonly (readonly [string, string])[] = [
  [
    'sheet.changed',
    'the sheet was changed by an edit request (from an agent, or from a person sending edits directly; typing in ' +
      'the app does not make this event); the event has the counts (cells, formats, rows and columns inserted and ' +
      'deleted, sheets added, renamed and deleted, marks cleared) and the ids of up to 100 changed sheets, but no ' +
      'cell contents (read them with sheet_read)',
  ],
]

/**
 * ページの出来事（部屋が残す。TP-3 の `page.changed`。スライドの `slides.changed` と同じ形。SPEC v07 5.5 の L12）の意味。
 * get_events の説明文と手引き（get_guide）が使う。
 */
export const PAGE_EVENT_MEANINGS: readonly (readonly [string, string])[] = [
  [
    'page.changed',
    'the page was changed by an edit request (from an agent, or from a person sending edits directly; typing in ' +
      'the app does not make this event); the event has the counts (replaced, rewritten, format_set) and, when the ' +
      'format changed, the new "format", but no source text (read it with page_read)',
  ],
]

export function eventTypeName(stored: string): string {
  return EVENT_TYPE_NAMES[stored] ?? stored
}

function toEventView(row: EventRow): EventView {
  const kind = row.actorVia === 'system' ? 'system' : row.actorVia === 'session' ? 'person' : 'agent'
  return {
    artifactId: row.artifactId,
    seq: row.seq,
    type: eventTypeName(row.type),
    payload: row.payload,
    actor: {
      kind,
      userId: row.actorUserId,
      name: row.actorUserId === null ? null : displayName(row.actorName, row.actorEmail),
    },
    createdAt: row.createdAt,
  }
}

// ---------------------------------------------------------------------------------------------
// 1つの文書・ボード
// ---------------------------------------------------------------------------------------------

/** 文: `after` より後の出来事を、連番の順に `limit` 個まで。 */
export function eventsAfterStmt(db: DrizzleD1Database, artifactId: string, after: number, limit: number) {
  return db
    .select(EVENT_COLUMNS)
    .from(eventsTable)
    .leftJoin(eventActor, eq(eventsTable.actorUserId, eventActor.id))
    .where(and(eq(eventsTable.artifactId, artifactId), gt(eventsTable.seq, after)))
    .orderBy(eventsTable.seq)
    .limit(limit)
}

export interface EventsPage {
  events: EventView[]
  /** 次に `after` に渡す連番（返した最後の番号。1つも無ければ、渡された `after`）。 */
  next: number
  /** まだ続きがあるか。 */
  more: boolean
}

/** 読んだ行（`limit + 1` 個まで）を、返す形にする。 */
export function toEventsPage(rows: EventRow[], after: number, limit: number): EventsPage {
  const page = rows.slice(0, limit).map(toEventView)
  return { events: page, next: page.length > 0 ? page[page.length - 1].seq : after, more: rows.length > limit }
}

/** 1つの文書・ボードの出来事を読む。**権限は確かめない**（呼ぶ側が、`events.read` を先に確かめる）。 */
export async function readEvents(
  db: DrizzleD1Database,
  artifactId: string,
  after: number,
  limit: number = EVENTS_DEFAULT_LIMIT,
): Promise<EventsPage> {
  return toEventsPage(await eventsAfterStmt(db, artifactId, after, limit + 1), after, limit)
}

// ---------------------------------------------------------------------------------------------
// 全部（文書・ボードをまたいで読む）— 案
// ---------------------------------------------------------------------------------------------

/** 「全部」の続きのしるし。`<時刻>` か、`<時刻>.<連番>.<文書の ID>`。呼ぶ側は、中身を読まずに渡し返す。 */
export interface AllEventsCursor {
  createdAt: number
  /** 同じ時刻の中での位置。無ければ「その時刻までは、全部読んだ」。 */
  at: { artifactId: string; seq: number } | null
}

const CURSOR_RE = /^(\d{1,16})(?:\.(\d{1,16})\.(.{1,128}))?$/

export function parseAllEventsCursor(value: string): AllEventsCursor | null {
  const m = CURSOR_RE.exec(value)
  if (!m) return null
  const createdAt = Number(m[1])
  if (!Number.isSafeInteger(createdAt)) return null
  if (m[2] === undefined) return { createdAt, at: null }
  const seq = Number(m[2])
  if (!Number.isSafeInteger(seq)) return null
  return { createdAt, at: { artifactId: m[3], seq } }
}

export const formatAllEventsCursor = (cursor: AllEventsCursor): string =>
  cursor.at === null ? String(cursor.createdAt) : `${cursor.createdAt}.${cursor.at.seq}.${cursor.at.artifactId}`

export interface AllEventsPage {
  events: EventView[]
  /** 次に `cursor` に渡すしるし。 */
  next: string
  more: boolean
}

export interface AllEventsOptions {
  /** 続きのしるし（前の答えの `next`）。無ければ、いちばん古い出来事から。`'now'` は「いまから後だけ」。 */
  cursor?: string | null
  limit?: number
  /** 権限の期限を比べる時刻。 */
  now?: number
  /** テスト用。 */
  settleMs?: number
  /**
   * 待つ読み方の読み直し（TC-6a）。読める行が無いとき、`next` を、この読みの水位（いま − 待ち幅。`"now"` と同じ点）まで
   * 進める。水位より前の行は、この読みで全部たどったので、落とす行は出ない（`"now"` と同じ決まり）。次の読み直しは、
   * 新しい数秒分の行だけをたどる。待たない読み方では使わない（答えは前と同じ）。
   */
  advanceWhenEmpty?: boolean
}

/**
 * 読める文書・ボードの全部の出来事を、時刻の順に読む（MCP の `get_events` で id を言わない読み方。案）。
 *
 * - **返すのは、この人が今 `events.read` をできる文書・ボードの出来事だけ**（一覧と同じ条件 `visibleArtifacts` を、
 *   同じ1つの問い合わせの中で掛ける。権限の無いものは、行ごと出ない。取り消し・期限切れ・ごみ箱も同じ）。
 * - 順は、(時刻, 文書の ID, 連番)。同じ文書の中では、いつも連番の順になる。
 * - 続きは `next` のしるしで読む。しるしは、返した最後の行の (時刻, 連番, 文書の ID)。
 * - **抜けを作らないための決まり**: 出来事の時刻は、書き込んだ時の D1 の時計で入る（db/comments.ts の `DB_NOW_MS`）。
 *   書き込みは1つずつ順なので、時刻は書き込まれた順に並ぶ。それでも、同じミリ秒の中の順と、時計のわずかなずれが
 *   あるので、**いまから `ALL_EVENTS_SETTLE_MS` より新しい出来事は、まだ返さない**（次の呼び出しで返る）。
 *   文書を1つ指す読み方（連番）には、この遅れは無い。
 * - あとから読めるようになった文書の、しるしより前の出来事は、出ない（その文書を、連番で読めば出る）。
 *
 * 「誰か」の鍵・許可が死んでいるとき（取り消し・期限切れ）は、何も返らない（一覧と同じ）。
 */
export async function readAllEvents(
  db: DrizzleD1Database,
  person: Principal,
  options: AllEventsOptions = {},
): Promise<AllEventsPage | { error: 'invalid_cursor' }> {
  const limit = options.limit ?? EVENTS_DEFAULT_LIMIT
  const settleMs = options.settleMs ?? ALL_EVENTS_SETTLE_MS
  const watermark = sql`(${DB_NOW_MS} - ${settleMs})`
  const readWatermark = async () =>
    (await db.all<{ watermark: number }>(sql`SELECT ${watermark} AS watermark`))[0].watermark

  if (options.cursor === 'now') return { events: [], next: String(await readWatermark()), more: false }
  let cursor: AllEventsCursor | null = null
  if (options.cursor != null) {
    cursor = parseAllEventsCursor(options.cursor)
    if (cursor === null) return { error: 'invalid_cursor' }
  }

  // 待つ読み方の読み直しでは、水位を先に1つの値に決め、行の読みと、空のときの `next` の両方に同じ値を使う。
  const fixed = options.advanceWhenEmpty ? await readWatermark() : null
  const upTo = fixed === null ? watermark : sql`${fixed}`
  const visible = visibleArtifacts(person, options.now ?? Date.now(), 'events.read')
  const afterCursor =
    cursor === null
      ? sql`1 = 1`
      : cursor.at === null
        ? sql`${eventsTable.createdAt} > ${cursor.createdAt}`
        : sql`(${eventsTable.createdAt} > ${cursor.createdAt}
            OR (${eventsTable.createdAt} = ${cursor.createdAt} AND (${eventsTable.artifactId} > ${cursor.at.artifactId}
              OR (${eventsTable.artifactId} = ${cursor.at.artifactId} AND ${eventsTable.seq} > ${cursor.at.seq}))))`

  const rows = await db
    .select(EVENT_COLUMNS)
    .from(eventsTable)
    // 別名を付けない（`visible.where` が "artifacts" という名前を使っている）。
    .innerJoin(artifacts, eq(artifacts.id, eventsTable.artifactId))
    .leftJoin(eventActor, eq(eventsTable.actorUserId, eventActor.id))
    .where(and(visible.where, sql`${eventsTable.createdAt} <= ${upTo}`, afterCursor))
    .orderBy(eventsTable.createdAt, eventsTable.artifactId, eventsTable.seq)
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  const next = last
    ? formatAllEventsCursor({ createdAt: last.createdAt, at: { artifactId: last.artifactId, seq: last.seq } })
    : fixed !== null && (cursor === null || fixed >= cursor.createdAt)
      ? String(fixed)
      : cursor !== null
        ? formatAllEventsCursor(cursor)
        : // 空の結果の直後に書き込まれた行を飛ばさない。別の問い合わせで時刻を進めない。
          '0'
  return { events: page.map(toEventView), next, more: rows.length > limit }
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

const invalid = (what: string, fix: string) => apiError('invalid_query', `The ${what} is not valid.`, fix)

/** 0 以上の整数。無ければ `fallback`。形が違えば null。 */
function readCount(value: string | undefined, fallback: number, max: number): number | null {
  if (value === undefined) return fallback
  if (!/^\d{1,16}$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n <= max ? n : null
}

export const events = new Hono<AppEnv>()

// 1つの文書・ボードの出来事。権限の材料と、出来事の行を、同じ1回の問い合わせで読む。
events.get('/artifacts/:id/events', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const db = c.get('db')
  const person = c.get('person')
  const artifactId = c.req.param('id')
  const now = Date.now()
  const after = readCount(c.req.query('after'), 0, Number.MAX_SAFE_INTEGER)
  const limit = readCount(c.req.query('limit'), EVENTS_DEFAULT_LIMIT, EVENTS_MAX_LIMIT)
  // 形の違う問い合わせでも、先に権限を確かめる（権限の無い人に、「形が違う」と教えない）。その間、文は無難な値で作る。
  const { facts, extras } = await collectFacts(
    db,
    { principals: [person], artifactIds: [artifactId] },
    eventsAfterStmt(db, artifactId, after ?? 0, (limit && limit > 0 ? limit : 1) + 1),
  )
  const decision = decideArtifact(facts, person, artifactId, 'events.read', now)
  if (!decision.ok) {
    if (decision.outcome === 'deny' && decision.reason === 'role_insufficient') {
      return c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)
    }
    const { status, body } = denyResponse(decision)
    return c.json(body, status)
  }
  if (after === null)
    return c.json(
      invalid('`after` number', 'Pass the `next` number from the previous answer.'),
      API_STATUS.unprocessable,
    )
  if (limit === null || limit < 1) {
    return c.json(invalid('`limit`', `Pass a number from 1 to ${EVENTS_MAX_LIMIT}.`), API_STATUS.unprocessable)
  }
  return c.json(toEventsPage(extras[0], after, limit))
})

// 全部。絞り込みは、問い合わせの中（`readAllEvents`）。
events.get('/events', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const limit = readCount(c.req.query('limit'), EVENTS_DEFAULT_LIMIT, EVENTS_MAX_LIMIT)
  if (limit === null || limit < 1) {
    return c.json(invalid('`limit`', `Pass a number from 1 to ${EVENTS_MAX_LIMIT}.`), API_STATUS.unprocessable)
  }
  const page = await readAllEvents(c.get('db'), c.get('person'), { cursor: c.req.query('cursor'), limit })
  if ('error' in page) {
    return c.json(
      invalid('`cursor`', 'Pass the `next` value from the previous answer, or leave it out.'),
      API_STATUS.unprocessable,
    )
  }
  return c.json(page)
})
