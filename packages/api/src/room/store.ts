// 部屋の SQLite への保存（SPEC 5.1、5.3、6.2）。
//
// 表（SPEC 5.3）:
//   y_log        受け取った Yjs の更新（kind='u'）と、まとめた写し（kind='s'）。1行は最大 1 MiB。
//                大きいものは複数の行に分ける（more=1 は「次の行に続く」）。
//   y_meta       数（改訂番号 `rev`、まとめた回数）。
//   used_tokens  使った接続券の番号（1回きり）。
//   block_ver    ブロック・要素ごとの、最後に変わった改訂番号（段2a・3a が書く。ここでは表だけ作る）。
//   room_kv      文字の値（種類、アラームの予定、保留の印など）。
//
// 決まり:
//   - 入れるのは「受け取った更新そのもの」。Yjs がまだ当てられない更新（先の編集を待つもの）も入る。
//     写し（`Y.encodeStateAsUpdate`）には、保留中の更新も含まれるので、まとめても消えない。
//   - **更新の追記と、改訂番号（と、一緒に書くもの）は、1つの取引**（`transactionSync`）。途中で例外になれば、
//     全部が巻き戻る（Cloudflare の資料: "If callback() throws an exception, the transaction will be rolled back."
//     https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ 2026-11-24 に確かめた）。
//   - まとめ（compact）は、1つの取引で y_log を全部消し、今の文書の全体を kind='s' の行として入れ直す。
//   - 読み込みは、seq の順に行をつなぎ、1つずつ Yjs に当てる。写しも更新も同じ形なので区別しない。
//   - 読み込みで当てられない行は、飛ばして数える。行は消さない。数えている間は、まとめを止める（damaged）。
//     部屋は、その間、編集を受けない（room.ts）。管理者への知らせと修復は repair.ts（T1-4b）。
//
// 元にしたもの: 段0 試作A の src/store.ts。足したのは、改訂番号、1つの取引、接続券、room_kv。

import * as Y from 'yjs'

export interface StoreOptions {
  /** まとめを始める、更新の行数。 */
  compactAfterUpdates: number
  /** まとめを始める、更新の合計のバイト数（写しのほうが大きければ、写しの大きさ）。 */
  compactAfterBytes: number
  /** 1行に入れる BLOB の大きさ。公式の上限（1行・1値 8 MB）よりずっと小さくする。 */
  chunkBytes: number
}

export interface StoreStats {
  rows: number
  snapshotRows: number
  snapshotBytes: number
  updateRows: number
  updateBytes: number
  compactions: number
  skippedOnLoad: number
  compactionBlocked: boolean
  rev: number
}

/** 取引の中で、追記と一緒に書けるもの（中身の検査や、段2a・3a の手当てが使う）。 */
export interface RoomTx {
  /** この取引で進んだ後の改訂番号。 */
  readonly rev: number
  /** 追記した更新の、最後の行の番号（y_log.seq）。 */
  readonly seq: number
  kvSet(key: string, value: string): void
  kvDelete(key: string): void
  /** ブロック・要素の、最後に変わった改訂番号を書く（`rev` を渡さなければ、この取引の番号）。 */
  setBlockVersion(blockId: string, o?: { hash?: string | null; deleted?: boolean; rev?: number }): void
  /**
   * この取引では改訂番号を進めない（T2a-3）。当てても文書が変わらない更新（先の編集を待つだけの更新など）は、
   * 保存しても番号を進めない（エージェントの「元にした番号」の照合を、中身が同じなのに外さないため）。
   */
  keepRev(): void
}

/** 1つの SQL に渡す値の数の上限（Durable Object の SQL は 100 まで）。 */
const KV_BATCH = 100

export const LOAD_ORIGIN = Symbol('load-from-sqlite')

function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}

function concat(parts: Uint8Array[]): Uint8Array {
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

/** 部屋が使う、保存の入口のうち、ここで使う部分。 */
export type RoomStorage = Pick<DurableObjectStorage, 'sql' | 'transactionSync'>

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS y_log (
    seq  INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT    NOT NULL CHECK (kind IN ('s','u')),
    more INTEGER NOT NULL DEFAULT 0,
    data BLOB    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS y_meta (
    key   TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS used_tokens (
    jti TEXT PRIMARY KEY,
    exp INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS used_tokens_exp ON used_tokens (exp);
  CREATE TABLE IF NOT EXISTS block_ver (
    block_id TEXT PRIMARY KEY,
    rev      INTEGER NOT NULL,
    hash     TEXT,
    deleted  INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS room_kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

export class RoomStore {
  #storage: RoomStorage
  #sql: SqlStorage
  #opts: StoreOptions
  // 下の数は、読み込みのときに数え直す（メモリーの中だけ）。
  #snapshotRows = 0
  #snapshotBytes = 0
  #updateRows = 0
  #updateBytes = 0
  #skipped = 0
  /** 読み込みで当てられなかった記録の、最初の行の番号（修復の点検と、管理者への知らせの重複よけに使う）。 */
  #badSeqs: number[] = []
  #rev: number

  constructor(storage: RoomStorage, opts: StoreOptions) {
    this.#storage = storage
    this.#sql = storage.sql
    this.#opts = opts
    this.#sql.exec(SCHEMA)
    this.#rev = this.#meta('rev')
  }

  #meta(key: string): number {
    const row = this.#sql.exec<{ value: number }>('SELECT value FROM y_meta WHERE key = ?', key).toArray()[0]
    return row?.value ?? 0
  }

  // ---- 本文 -----------------------------------------------------------------------------------

  /** 保存してある中身を文書に当てる。当てた更新の数を返す。 */
  load(doc: Y.Doc): number {
    this.#snapshotRows = this.#snapshotBytes = 0
    this.#updateRows = this.#updateBytes = 0
    this.#skipped = 0
    this.#badSeqs = []
    this.#rev = this.#meta('rev')
    let applied = 0
    let parts: Uint8Array[] = []
    let first = 0
    doc.transact(() => {
      const cursor = this.#sql.exec<{ seq: number; kind: string; more: number; data: ArrayBuffer }>(
        'SELECT seq, kind, more, data FROM y_log ORDER BY seq',
      )
      for (const row of cursor) {
        const bytes = new Uint8Array(row.data)
        if (parts.length === 0) first = row.seq
        if (row.kind === 's') {
          this.#snapshotRows++
          this.#snapshotBytes += bytes.byteLength
        } else {
          this.#updateRows++
          this.#updateBytes += bytes.byteLength
        }
        parts.push(bytes)
        if (row.more) continue
        try {
          Y.applyUpdate(doc, parts.length === 1 ? parts[0] : concat(parts), LOAD_ORIGIN)
          applied++
        } catch {
          // 1行が読めなくても、部屋が二度と開かなくなるよりはよい。飛ばして、数えておく。
          // 行そのものは消さない。数えている間は、まとめを止める（damaged）。中身は記録に出さない。
          this.#skipped++
          this.#badSeqs.push(first)
          console.error('room store: skipped a stored update that could not be applied')
        }
        parts = []
      }
    }, LOAD_ORIGIN)
    if (parts.length > 0) {
      // 分けた行は1つの取引で書くので、ここには来ないはず。
      this.#skipped++
      this.#badSeqs.push(first)
      console.error('room store: incomplete chunk group at the end of the stored log')
    }
    return applied
  }

  /**
   * 更新を1つ受け入れる: **追記・改訂番号・一緒に書くもの（`extra`）を、1つの取引で書く。**
   * 途中で例外になれば、何も残らない（メモリーの数も進めない）。
   */
  commit(update: Uint8Array, extra?: (tx: RoomTx) => void): { rev: number; seq: number; advanced: boolean } {
    let rows = 0
    let seq = 0
    const rev = this.#rev + 1
    let keep = false
    const writeRev = (value: number) =>
      this.#sql.exec(
        "INSERT INTO y_meta (key, value) VALUES ('rev', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        value,
      )
    this.#storage.transactionSync(() => {
      rows = this.#insertRows('u', update)
      seq = this.#sql.exec<{ seq: number }>('SELECT MAX(seq) AS seq FROM y_log').one().seq
      writeRev(rev)
      extra?.({
        rev,
        seq,
        kvSet: (key, value) => this.kvSet(key, value),
        kvDelete: (key) => this.kvDelete(key),
        setBlockVersion: (blockId, o = {}) => {
          this.#sql.exec(
            `INSERT INTO block_ver (block_id, rev, hash, deleted) VALUES (?, ?, ?, ?)
             ON CONFLICT (block_id) DO UPDATE SET rev = excluded.rev, hash = excluded.hash, deleted = excluded.deleted`,
            blockId,
            o.rev ?? rev,
            o.hash ?? null,
            o.deleted ? 1 : 0,
          )
        },
        keepRev: () => {
          keep = true
        },
      })
      // 番号を進めない取引では、書いた番号を元に戻す（同じ取引の中なので、外からは進んだ番号は見えない）。
      if (keep) writeRev(this.#rev)
    })
    if (!keep) this.#rev = rev
    this.#updateRows += rows
    this.#updateBytes += update.byteLength
    return { rev: this.#rev, seq, advanced: !keep }
  }

  /** 1つの取引で、追記をせずに書く（文字を救う表の片づけ、出来事の送り口など）。 */
  write(fn: () => void): void {
    this.#storage.transactionSync(fn)
  }

  /** 今の改訂番号（SPEC 5.3）。部屋が更新を1つ受け入れるたびに 1 進む。 */
  get rev(): number {
    return this.#rev
  }

  /** 保存してある合計のバイト数（写し＋更新）。文書の上限と比べる。 */
  get storedBytes(): number {
    return this.#snapshotBytes + this.#updateBytes
  }

  get updateRows(): number {
    return this.#updateRows
  }

  /**
   * 読み込みのときに、当てられない記録があった。
   * まとめると、その記録が消えて二度と取り戻せないので、直すまで、まとめを止める。
   */
  get damaged(): boolean {
    return this.#skipped > 0
  }

  /** 読み込みで当てられなかった記録の、最初の行の番号。 */
  get badSeqs(): readonly number[] {
    return this.#badSeqs
  }

  shouldCompact(): boolean {
    if (this.damaged) return false
    if (this.#updateRows >= this.#opts.compactAfterUpdates) return true
    // 大きい文書を小さい更新のたびに書き直さないよう、写しより小さい間は待つ。
    return this.#updateRows > 0 && this.#updateBytes >= Math.max(this.#opts.compactAfterBytes, this.#snapshotBytes)
  }

  /** まとめる: 記録を、今の文書の全体1つに置き換える。止めているときは何もせず false を返す。 */
  compact(doc: Y.Doc): boolean {
    if (this.damaged) return false
    const snapshot = Y.encodeStateAsUpdate(doc)
    let rows = 0
    this.#storage.transactionSync(() => {
      this.#sql.exec('DELETE FROM y_log')
      rows = this.#insertRows('s', snapshot)
      this.#sql.exec(
        "INSERT INTO y_meta (key, value) VALUES ('compactions', 1) ON CONFLICT (key) DO UPDATE SET value = value + 1",
      )
    })
    this.#snapshotRows = rows
    this.#snapshotBytes = snapshot.byteLength
    this.#updateRows = 0
    this.#updateBytes = 0
    return true
  }

  /**
   * 「軽くする」（世代替え。TC-2）: 記録を、**別の文書**の全体1つに置き換える（`compact` は同じ文書の写し）。1つの取引で、
   * `extra`（世代の番号など）と一緒に書く。改訂番号・番号の表（block_ver）・kv は変えない（持ち越し）。メモリーの文書は
   * 変えないので、呼んだ後は、部屋を保存から開き直す（room.ts）。壊れた記録があるときは何もせず false。
   */
  replaceLog(update: Uint8Array, extra?: () => void): boolean {
    if (this.damaged) return false
    let rows = 0
    this.#storage.transactionSync(() => {
      this.#sql.exec('DELETE FROM y_log')
      rows = this.#insertRows('s', update)
      extra?.()
    })
    this.#snapshotRows = rows
    this.#snapshotBytes = update.byteLength
    this.#updateRows = 0
    this.#updateBytes = 0
    return true
  }

  /** 表があれば、行を全部消す（取引の中で呼ぶ。文字を救う表など、部屋の外の作業が作る表）。 */
  clearTableIfExists(table: string): void {
    if (!/^[a-z_]+$/.test(table)) throw new Error('room store: bad table name')
    const found = this.#sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table)
      .toArray().length
    if (found > 0) this.#sql.exec(`DELETE FROM ${table}`)
  }

  #insertRows(kind: 's' | 'u', bytes: Uint8Array): number {
    const size = this.#opts.chunkBytes
    const total = Math.max(1, Math.ceil(bytes.byteLength / size))
    for (let i = 0; i < total; i++) {
      const part = bytes.subarray(i * size, Math.min((i + 1) * size, bytes.byteLength))
      this.#sql.exec(
        'INSERT INTO y_log (kind, more, data) VALUES (?, ?, ?)',
        kind,
        i < total - 1 ? 1 : 0,
        toArrayBuffer(part),
      )
    }
    return total
  }

  stats(): StoreStats {
    return {
      rows: this.#sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM y_log').one().n,
      snapshotRows: this.#snapshotRows,
      snapshotBytes: this.#snapshotBytes,
      updateRows: this.#updateRows,
      updateBytes: this.#updateBytes,
      compactions: this.#meta('compactions'),
      skippedOnLoad: this.#skipped,
      compactionBlocked: this.damaged,
      rev: this.#rev,
    }
  }

  // ---- 接続券（1回きり） -------------------------------------------------------------------------

  ticketUsed(jti: string): boolean {
    return this.#sql.exec('SELECT 1 FROM used_tokens WHERE jti = ?', jti).toArray().length > 0
  }

  /** 使った番号を、期限まで覚える。期限が過ぎた番号は、ここで消す（期限の過ぎた券は、署名の確かめで断られる）。 */
  consumeTicket(jti: string, exp: number, now: number): void {
    this.#sql.exec('DELETE FROM used_tokens WHERE exp < ?', now)
    this.#sql.exec('INSERT INTO used_tokens (jti, exp) VALUES (?, ?)', jti, exp)
  }

  usedTicketCount(): number {
    return this.#sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM used_tokens').one().n
  }

  // ---- 文字の値 ---------------------------------------------------------------------------------

  kvGet(key: string): string | null {
    const row = this.#sql.exec<{ value: string }>('SELECT value FROM room_kv WHERE key = ?', key).toArray()[0]
    return row?.value ?? null
  }

  kvSet(key: string, value: string): void {
    this.#sql.exec(
      'INSERT INTO room_kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      key,
      value,
    )
  }

  kvDelete(key: string): void {
    this.#sql.exec('DELETE FROM room_kv WHERE key = ?', key)
  }

  /** たくさんのキーを、まとめて読む（1つの SQL で最大 `KV_BATCH` 個）。無いキーは入らない（TC-9）。 */
  kvGetMany(keys: readonly string[]): Map<string, string> {
    const out = new Map<string, string>()
    for (let i = 0; i < keys.length; i += KV_BATCH) {
      const part = keys.slice(i, i + KV_BATCH)
      const rows = this.#sql
        .exec<{ key: string; value: string }>(
          `SELECT key, value FROM room_kv WHERE key IN (${part.map(() => '?').join(',')})`,
          ...part,
        )
        .toArray()
      for (const r of rows) out.set(r.key, r.value)
    }
    return out
  }

  /** たくさんの値を、まとめて書く（取引の中で呼ぶ。1つの SQL で最大 `KV_BATCH / 2` 行）。 */
  kvSetMany(entries: readonly (readonly [string, string])[]): void {
    const per = KV_BATCH / 2
    for (let i = 0; i < entries.length; i += per) {
      const part = entries.slice(i, i + per)
      this.#sql.exec(
        `INSERT INTO room_kv (key, value) VALUES ${part.map(() => '(?, ?)').join(',')}
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        ...part.flat(),
      )
    }
  }

  /** `prefix` で始まるキーの値を、キーの順に返す。`limit` を渡せば、頭からその数だけ（SQL で切る。全部は読まない）。 */
  kvList(prefix: string, limit?: number): { key: string; value: string }[] {
    if (limit !== undefined) {
      return this.#sql
        .exec<{ key: string; value: string }>(
          'SELECT key, value FROM room_kv WHERE key >= ? AND key < ? ORDER BY key LIMIT ?',
          prefix,
          `${prefix}￿`,
          limit,
        )
        .toArray()
    }
    return this.#sql
      .exec<{ key: string; value: string }>(
        'SELECT key, value FROM room_kv WHERE key >= ? AND key < ? ORDER BY key',
        prefix,
        `${prefix}￿`,
      )
      .toArray()
  }

  /** ブロック・要素の、最後に変わった改訂番号の全部（T2a-3 の追跡が、作るときに1度読む）。 */
  blockVersions(): { id: string; ver: number; hash: string; deleted: boolean }[] {
    return this.#sql
      .exec<{ block_id: string; rev: number; hash: string | null; deleted: number }>(
        'SELECT block_id, rev, hash, deleted FROM block_ver',
      )
      .toArray()
      .map((r) => ({ id: r.block_id, ver: r.rev, hash: r.hash ?? '', deleted: r.deleted === 1 }))
  }

  /** ブロック・要素の、最後に変わった改訂番号（段2a・3a の照合が読む）。無ければ null。 */
  blockVersion(blockId: string): { rev: number; hash: string | null; deleted: boolean } | null {
    const row = this.#sql
      .exec<{ rev: number; hash: string | null; deleted: number }>(
        'SELECT rev, hash, deleted FROM block_ver WHERE block_id = ?',
        blockId,
      )
      .toArray()[0]
    return row ? { rev: row.rev, hash: row.hash, deleted: row.deleted === 1 } : null
  }

  /**
   * 番号の表の、名前が頭のどれかで始まる行の番号（1回の問い合わせ。シートの読む口が、セルごとの番号をまとめて読む。TS-2）。
   * 頭が名前そのもの（`sheets` など）の行も入る。
   */
  blockVersionsWithPrefix(prefixes: readonly string[]): Map<string, number> {
    const out = new Map<string, number>()
    if (prefixes.length === 0) return out
    const where = prefixes.map(() => 'substr(block_id, 1, ?) = ?').join(' OR ')
    const args = prefixes.flatMap((p) => [p.length, p])
    for (const row of this.#sql
      .exec<{ block_id: string; rev: number }>(`SELECT block_id, rev FROM block_ver WHERE ${where}`, ...args)
      .toArray())
      out.set(row.block_id, row.rev)
    return out
  }
}
