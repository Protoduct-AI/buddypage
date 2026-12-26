// 部屋の点検と修復（SPEC 6.2「壊れた記録」、9.4。試作A の 6.4 の2、追記の重い2）。
//
// 読み込みで当てられない記録が見つかると、部屋は「復元が不完全」になり、編集を止める（room.ts の `frozen`）。
// このファイルは、その後の3つを持つ:
//   1. 知らせ（`reportDamage`）: 組織の管理者（admin・owner）に通知を入れ、監査の記録に残す。中身は入れない。
//   2. 点検（`inspectRoomLog`）: 部屋の記録を、**別の文書**（部屋の文書とは別の Y.Doc）に、最初から1つずつ当てて
//      確かめる。当てられない記録、末尾の欠けた分割、頼る先を失って当たらないまま残る編集を数え、確かめた結果の
//      ハッシュ（SHA-256）を返す。**本文は返さない**（数とハッシュだけ）。
//   3. 修復（`repairRoomLog`）: 管理者が点検の結果を見て選ぶ。
//      - `quarantine`: 当てられない記録を R2 に退避して記録から外し、確かめた文書を写し1つとして書き直す。
//        頼る先を失った編集があるときは、`acceptLoss` が無いと断る（壊れた1行を消すだけでは、それに頼る編集は
//        取り戻せない。失うものがあることを見せて、管理者が選ぶ）。
//      - `revert-to-snapshot`: 最後の正常な写しに戻す。その後の記録は全部 R2 に退避する（失う更新の数を見せ、
//        `acceptLoss` が要る。数は記録の行の数＝画面が送った更新の通の数で、打鍵の数ではない。TY-1 から画面は W の間の
//        打鍵を1通にまとめて送るので、1つの数が数十の打鍵にあたることがある）。保存した版（T1-7a）からの復元は、修復の後に、版の復元の道で行う。
//      どちらも、点検のハッシュ（`expectHash`）が今の記録と合うときだけ書く（見た結果と違う記録を書き換えない）。
//
// **ふつうの部屋の起動と、文書の上限に頼らない。** ここは部屋の SQLite を直接読み、部屋の文書（`this.document`）を
// 読み込まない。書き直すときも、文書の上限（`maxDocBytes`）では比べない（分割の大きさだけを使う）。
// 部屋は、修復の後に保存から立て直す（room.ts）。

import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import * as Y from 'yjs'
import { SYSTEM_ACTOR } from '../db/actor'
import { artifacts, auditLog, notifications, orgMembers } from '../db/schema'
import { roomQuarantinePrefix } from '../lib/storage'
import type { RoomStorage } from './store'

export const REPAIR_MODES = ['check', 'quarantine', 'revert-to-snapshot'] as const
export type RepairMode = (typeof REPAIR_MODES)[number]

export interface RepairRequest {
  mode: RepairMode
  /** 点検で返したハッシュ（書き換えるときは必須）。 */
  expectHash?: string
  /** 失う編集があっても進めるか。 */
  acceptLoss?: boolean
}

export function isRepairRequest(value: unknown): value is RepairRequest {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (!(REPAIR_MODES as readonly unknown[]).includes(v.mode)) return false
  if (v.expectHash !== undefined && (typeof v.expectHash !== 'string' || !/^[0-9a-f]{64}$/.test(v.expectHash)))
    return false
  if (v.acceptLoss !== undefined && typeof v.acceptLoss !== 'boolean') return false
  return true
}

/** 記録1つ（分割された行のまとまり）。 */
interface LogRecord {
  firstSeq: number
  lastSeq: number
  kind: 's' | 'u'
  rows: number
  bytes: Uint8Array
  /** 末尾の分割が欠けている。 */
  incomplete: boolean
}

export interface BadRecord {
  firstSeq: number
  rows: number
  bytes: number
  reason: 'apply' | 'incomplete'
}

/** 点検の結果。**本文は入れない。** */
export interface RoomLogCheck {
  rows: number
  records: number
  /** 当てられない記録。 */
  bad: BadRecord[]
  /** 当てた後も、頼る先が無くて当たらないまま残る記録の数（取り戻せない編集）。 */
  stranded: number
  /** 最後の正常な写し（まとめた行）の、最初の行の番号。無ければ null。 */
  lastSnapshotSeq: number | null
  /**
   * 最後の正常な写しの後の記録の数（`revert-to-snapshot` で失う更新の数）。1つは、画面が送った更新の1通（TY-1 から、W の間の
   * 打鍵をまとめた1通）か、エージェント・部屋の書き込み1回。打鍵の数ではない。
   */
  afterSnapshot: number
  /** 確かめた文書（壊れた記録を外したもの）の大きさ。 */
  verifiedBytes: number
  /** 今の記録の点検の印（SHA-256。修復の `expectHash` に渡す）。 */
  hash: string
}

export type RepairOutcome =
  | { ok: true; mode: 'check'; check: RoomLogCheck }
  | { ok: true; mode: Exclude<RepairMode, 'check'>; check: RoomLogCheck; quarantined: number; rows: number }
  | {
      ok: false
      status: 409 | 503
      error: 'hash_mismatch' | 'loss_requires_consent' | 'nothing_to_repair' | 'quarantine_failed'
      check: RoomLogCheck
    }

/** 部屋の記録を、行の順に、記録ごとにまとめて読む。 */
function readLog(storage: RoomStorage): { records: LogRecord[]; rows: number } {
  const records: LogRecord[] = []
  let rows = 0
  let parts: Uint8Array[] = []
  let head: { seq: number; kind: 's' | 'u' } | null = null
  let last = 0
  const cursor = storage.sql.exec<{ seq: number; kind: string; more: number; data: ArrayBuffer }>(
    'SELECT seq, kind, more, data FROM y_log ORDER BY seq',
  )
  const flush = (incomplete: boolean) => {
    if (!head) return
    records.push({
      firstSeq: head.seq,
      lastSeq: last,
      kind: head.kind,
      rows: parts.length,
      bytes: concat(parts),
      incomplete,
    })
    parts = []
    head = null
  }
  for (const row of cursor) {
    rows++
    if (!head) head = { seq: row.seq, kind: row.kind === 's' ? 's' : 'u' }
    parts.push(new Uint8Array(row.data))
    last = row.seq
    if (!row.more) flush(false)
  }
  flush(true)
  return { records, rows }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]
  let len = 0
  for (const p of parts) len += p.byteLength
  const out = new Uint8Array(len)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out
}

/**
 * 記録を、新しい文書に1つずつ当てる。当てられない記録は外す（失敗で汚れた文書は、それまでの正常な記録から
 * 作り直す）。`upTo` を渡すと、その位置までの記録だけを当てる。
 */
function replay(records: readonly LogRecord[], upTo = records.length): { doc: Y.Doc; bad: Set<number> } {
  const bad = new Set<number>()
  const good: LogRecord[] = []
  let doc = new Y.Doc()
  for (let i = 0; i < upTo; i++) {
    const record = records[i]
    if (record.incomplete) {
      bad.add(i)
      continue
    }
    try {
      Y.applyUpdate(doc, record.bytes)
      good.push(record)
    } catch {
      bad.add(i)
      doc.destroy()
      doc = new Y.Doc()
      for (const g of good) Y.applyUpdate(doc, g.bytes)
    }
  }
  return { doc, bad }
}

/** 当てた後も、頼る先が無くて当たらないまま残っている記録の数。 */
function countStranded(doc: Y.Doc, records: readonly LogRecord[], bad: ReadonlySet<number>): number {
  let stranded = 0
  records.forEach((record, i) => {
    if (bad.has(i)) return
    try {
      const { structs } = Y.decodeUpdate(record.bytes)
      if (structs.some((s) => s.id.clock + s.length > Y.getState(doc.store, s.id.client))) stranded++
    } catch {
      stranded++
    }
  })
  return stranded
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 点検の印: 記録の行の番号と中身から作る（同じ記録なら同じ印）。 */
async function logHash(records: readonly LogRecord[]): Promise<string> {
  const parts: Uint8Array[] = []
  for (const r of records) {
    parts.push(new TextEncoder().encode(`${r.firstSeq}:${r.lastSeq}:${r.kind}:${r.bytes.byteLength};`))
    parts.push(r.bytes)
  }
  return sha256Hex(concat(parts.length > 0 ? parts : [new Uint8Array(0)]))
}

interface Inspection {
  check: RoomLogCheck
  records: LogRecord[]
  bad: Set<number>
  verified: Y.Doc
  snapshotIndex: number
}

async function inspect(storage: RoomStorage): Promise<Inspection> {
  const { records, rows } = readLog(storage)
  const { doc, bad } = replay(records)
  let snapshotIndex = -1
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].kind === 's' && !bad.has(i)) {
      snapshotIndex = i
      break
    }
  }
  const check: RoomLogCheck = {
    rows,
    records: records.length,
    bad: [...bad].map((i) => ({
      firstSeq: records[i].firstSeq,
      rows: records[i].rows,
      bytes: records[i].bytes.byteLength,
      reason: records[i].incomplete ? 'incomplete' : 'apply',
    })),
    stranded: countStranded(doc, records, bad),
    lastSnapshotSeq: snapshotIndex >= 0 ? records[snapshotIndex].firstSeq : null,
    afterSnapshot: records.length - (snapshotIndex + 1),
    verifiedBytes: Y.encodeStateAsUpdate(doc).byteLength,
    hash: await logHash(records),
  }
  return { check, records, bad, verified: doc, snapshotIndex }
}

/** 点検だけ（書かない）。 */
export async function inspectRoomLog(storage: RoomStorage): Promise<RoomLogCheck> {
  const result = await inspect(storage)
  result.verified.destroy()
  return result.check
}

export interface RepairDeps {
  storage: RoomStorage
  /** 退避先（R2）。 */
  quarantine: Pick<R2Bucket, 'put'>
  artifactId: string
  now: number
  /** 書き直すときの、1行の大きさ。 */
  chunkBytes: number
  /**
   * 書き換えを始める直前に呼ぶ（部屋は、ここから書き込みと新しい接続を止め、終わったら保存から立て直す）。
   * 断ったとき（ハッシュが違う、失う編集への同意が無い）は呼ばない。
   */
  begin?: () => void
}

/** 点検し、頼まれたら修復する。書き換えたときは、呼んだ側（部屋）が、保存から立て直す。 */
export async function repairRoomLog(deps: RepairDeps, request: RepairRequest): Promise<RepairOutcome> {
  const found = await inspect(deps.storage)
  const { check, records } = found
  try {
    if (request.mode === 'check') return { ok: true, mode: 'check', check }
    if (request.expectHash !== check.hash) return { ok: false, status: 409, error: 'hash_mismatch', check }

    // 残すもの（書き直す文書）と、退避するもの。
    let keep: Y.Doc
    let drop: LogRecord[]
    let loss: number
    if (request.mode === 'quarantine') {
      if (check.bad.length === 0) return { ok: false, status: 409, error: 'nothing_to_repair', check }
      keep = found.verified
      drop = records.filter((_, i) => found.bad.has(i))
      loss = check.stranded
    } else {
      const upTo = found.snapshotIndex + 1
      keep = replay(records, upTo).doc
      found.verified.destroy()
      drop = records.slice(upTo)
      loss = drop.length
    }
    if (loss > 0 && request.acceptLoss !== true) {
      keep.destroy()
      return { ok: false, status: 409, error: 'loss_requires_consent', check }
    }
    // 点検（ハッシュを作る間に待ちがある）の後に、記録が増えていないか。ここから先は、待ちをはさまずに止める。
    const now = deps.storage.sql
      .exec<{ n: number; last: number | null }>('SELECT COUNT(*) AS n, MAX(seq) AS last FROM y_log')
      .one()
    if (now.n !== check.rows || (now.last ?? 0) !== (records.at(-1)?.lastSeq ?? 0)) {
      keep.destroy()
      return { ok: false, status: 409, error: 'hash_mismatch', check }
    }
    deps.begin?.()

    // 1. 退避（R2）。退避できなかったら、記録は書き換えない。
    try {
      for (const record of drop) {
        await deps.quarantine.put(
          `${roomQuarantinePrefix(deps.artifactId)}${deps.now}-${record.firstSeq}.bin`,
          record.bytes,
          {
            customMetadata: {
              kind: record.kind,
              rows: String(record.rows),
              firstSeq: String(record.firstSeq),
              lastSeq: String(record.lastSeq),
              incomplete: record.incomplete ? '1' : '0',
            },
          },
        )
      }
    } catch {
      keep.destroy()
      console.error('room repair: moving records to R2 failed; nothing was changed')
      return { ok: false, status: 503, error: 'quarantine_failed', check }
    }

    // 2. 書き直す（1つの取引）。確かめた文書を、写し1つとして入れる。文書の上限では比べない。
    const snapshot = Y.encodeStateAsUpdate(keep)
    keep.destroy()
    const size = Math.max(1, deps.chunkBytes)
    const total = Math.max(1, Math.ceil(snapshot.byteLength / size))
    deps.storage.transactionSync(() => {
      deps.storage.sql.exec('DELETE FROM y_log')
      for (let i = 0; i < total; i++) {
        const part = snapshot.subarray(i * size, Math.min((i + 1) * size, snapshot.byteLength))
        deps.storage.sql.exec(
          'INSERT INTO y_log (kind, more, data) VALUES (?, ?, ?)',
          's',
          i < total - 1 ? 1 : 0,
          part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
        )
      }
      deps.storage.sql.exec("DELETE FROM room_kv WHERE key LIKE 'damage:%'")
    })
    return { ok: true, mode: request.mode, check, quarantined: drop.length, rows: total }
  } finally {
    if (request.mode === 'check') found.verified.destroy()
  }
}

export interface DamageInfo {
  skipped: number
  rows: number
}

/**
 * 「復元が不完全」を、組織の管理者（admin・owner）に知らせ、監査の記録に残す。中身は入れない。
 * 失敗したら例外（呼んだ側は、次に起きたときにもう一度知らせる）。
 */
export async function reportDamage(
  db: DrizzleD1Database,
  artifactId: string,
  info: DamageInfo,
  now: number,
): Promise<{ admins: number }> {
  const [artifact] = await db
    .select({ orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!artifact) return { admins: 0 }
  const admins = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, artifact.orgId),
        inArray(orgMembers.role, ['admin', 'owner']),
        isNull(orgMembers.removedAt),
      ),
    )
  const audit = db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...SYSTEM_ACTOR,
    action: 'room.damaged',
    targetType: 'artifact',
    targetId: artifactId,
    artifactId,
    detail: { skipped: info.skipped, rows: info.rows },
    createdAt: now,
  })
  if (admins.length === 0) {
    await audit
  } else {
    const notes = db.insert(notifications).values(
      admins.map((a) => ({
        id: crypto.randomUUID(),
        recipientId: a.userId,
        type: 'room.damaged',
        artifactId,
        createdAt: now,
      })),
    )
    await db.batch([audit, notes])
  }
  return { admins: admins.length }
}

/** 部屋が、空の保存から D1 の版で始めたことを D1 に残す監査の名前（直し L）。複製したばかりかの見分けにも使う。 */
export const STARTED_FROM_VERSION_ACTION = 'room.started_from_version'

/**
 * 部屋が、空の保存から D1 の版で始めたことを、D1 に残す（直し L。SPEC v04 10.2a の1）。
 * - いつも: 監査 `room.started_from_version`（どの版から、複製したばかりか）。部屋の保存（room_kv）は消えうるので、
 *   「前に1度始めたか」は D1 のこの行で見る（保存が消えた写しを、複製したばかりと見誤らない）。
 * - 複製したばかりでないとき: 壊れたときと同じ知らせ（監査 `room.damaged` と、管理者への通知）も同じ取引で。
 * 失敗したら例外（呼んだ側は印を残し、次に起きたときに出し直す）。
 */
export async function reportStartedFromVersion(
  db: DrizzleD1Database,
  artifactId: string,
  start: { versionNo: number; freshCopy: boolean },
  now: number,
): Promise<void> {
  const [artifact] = await db
    .select({ orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!artifact) return
  const started = db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...SYSTEM_ACTOR,
    action: STARTED_FROM_VERSION_ACTION,
    targetType: 'artifact',
    targetId: artifactId,
    artifactId,
    detail: { versionNo: start.versionNo, freshCopy: start.freshCopy },
    createdAt: now,
  })
  if (start.freshCopy) {
    await started
    return
  }
  const admins = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, artifact.orgId),
        inArray(orgMembers.role, ['admin', 'owner']),
        isNull(orgMembers.removedAt),
      ),
    )
  const damaged = db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...SYSTEM_ACTOR,
    action: 'room.damaged',
    targetType: 'artifact',
    targetId: artifactId,
    artifactId,
    detail: { skipped: 0, rows: 0, startedFromVersion: start.versionNo, reason: 'storage_empty' },
    createdAt: now,
  })
  if (admins.length === 0) {
    await db.batch([started, damaged])
    return
  }
  const notes = db.insert(notifications).values(
    admins.map((a) => ({
      id: crypto.randomUUID(),
      recipientId: a.userId,
      type: 'room.damaged',
      artifactId,
      createdAt: now,
    })),
  )
  await db.batch([started, damaged, notes])
}
