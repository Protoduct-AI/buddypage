// 文字を救う対応表を、部屋の SQLite に置く（SPEC v05 の条件 a。T2a-3）。
//
// 部屋（Durable Object）の `ctx.storage.sql` と同じ「同期で呼べる exec」だけを使う（テストは同じ形の偽物）。
// 書くのは、部屋の更新の保存と**同じ取引の中**（呼ぶ側 = room.ts が、transactionSync の中で `write` を呼ぶ）。
// 続いた番号の文字は**範囲（始まり・長さ・行き先）にまとめて1行**（ranges.ts）。2万文字の段落を入れ直しても、
// 書く行は数行（前と後ろの変わらない部分、書き換えた部分、文字の入れ物）。
// 中身が変わらないとき（人の更新で、対応表が何も変わらないとき）は、何も書かない。
//
// 表:
//   rescue_char   古い文字の範囲 → 行き先。mode 0 = 「ずらす」（行き先も続いた番号。tclient・tclock が範囲の始まりの
//                 行き先）、1 = 「1か所」（範囲の全部が pos の場所へ。書き換えた部分の文字など）
//   rescue_text   古い文字の入れ物（Y.XmlText）→ 新しい入れ物の先頭
//   rescue_done   もう救った文字の範囲（2度は入れない）
//   rescue_noted  「消されなかった」と1度記録した古い文字の範囲
//   rescue_meta   待たせている文字（順番が入れ替わって先に届いた分）
// 期限（expires）は時刻そのものなので、部屋の立て直しをまたいでも同じに効く。

export interface SyncSql {
  exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): { toArray(): T[] }
}

export interface CharRow {
  client: number
  clock: number
  len: number
  mode: 0 | 1
  tclient: number | null
  tclock: number | null
  /** mode 1 の行き先（Yjs の相対位置の JSON の文字）。 */
  pos: string | null
  /** 古い入れ物の ID（"client:clock"）。 */
  root: string | null
  /** 古い文字（範囲の分）。人が後から打って救った文字は null。 */
  chars: string | null
  block: string
  expires: number
  epoch: number
  seq: number
}

export interface TextRow {
  client: number
  clock: number
  start: string
  block: string
  expires: number
  epoch: number
}

export interface DoneRow {
  client: number
  clock: number
  len: number
  expires: number
  seq: number
}

export interface NotedRow {
  client: number
  clock: number
  len: number
  seq: number
}

export interface RescueRows {
  chars: CharRow[]
  texts: TextRow[]
  done: DoneRow[]
  noted: NotedRow[]
  waiting: string | null
}

export interface RescueWrite {
  charsSet: CharRow[]
  charsDel: { client: number; clock: number }[]
  textsSet: TextRow[]
  textsDel: { client: number; clock: number }[]
  doneSet: DoneRow[]
  doneDel: { client: number; clock: number }[]
  notedSet: NotedRow[]
  notedDel: { client: number; clock: number }[]
  /** undefined = 変わっていない。 */
  waiting: string | undefined
}

/** 書いた行の数（Durable Objects の「書いた行」と、テストの見積もり）。 */
export interface RescueStoreStats {
  rowsWritten: number
  rowsDeleted: number
  flushes: number
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS rescue_char (
    client INTEGER NOT NULL, clock INTEGER NOT NULL, len INTEGER NOT NULL, mode INTEGER NOT NULL,
    tclient INTEGER, tclock INTEGER, pos TEXT, root TEXT, chars TEXT,
    block TEXT NOT NULL, expires INTEGER NOT NULL, epoch INTEGER NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY (client, clock)
  );
  CREATE TABLE IF NOT EXISTS rescue_text (
    client INTEGER NOT NULL, clock INTEGER NOT NULL, start TEXT NOT NULL,
    block TEXT NOT NULL, expires INTEGER NOT NULL, epoch INTEGER NOT NULL,
    PRIMARY KEY (client, clock)
  );
  CREATE TABLE IF NOT EXISTS rescue_done (
    client INTEGER NOT NULL, clock INTEGER NOT NULL, len INTEGER NOT NULL, expires INTEGER NOT NULL,
    seq INTEGER NOT NULL, PRIMARY KEY (client, clock)
  );
  CREATE TABLE IF NOT EXISTS rescue_noted (
    client INTEGER NOT NULL, clock INTEGER NOT NULL, len INTEGER NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY (client, clock)
  );
  CREATE TABLE IF NOT EXISTS rescue_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

const TABLES = ['rescue_char', 'rescue_text', 'rescue_done', 'rescue_noted', 'rescue_meta'] as const

const num = (v: unknown) => Number(v)
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v))
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v))

export class RescueStore {
  readonly stats: RescueStoreStats = { rowsWritten: 0, rowsDeleted: 0, flushes: 0 }

  constructor(private sql: SyncSql) {
    for (const statement of SCHEMA.split(';')) if (statement.trim()) sql.exec(statement)
  }

  load(): RescueRows {
    const rows = <T extends Record<string, SqlStorageValue>>(q: string) => this.sql.exec<T>(q).toArray()
    const chars = rows('SELECT * FROM rescue_char ORDER BY client, clock').map(
      (r): CharRow => ({
        client: num(r.client),
        clock: num(r.clock),
        len: num(r.len),
        mode: num(r.mode) === 1 ? 1 : 0,
        tclient: numOrNull(r.tclient),
        tclock: numOrNull(r.tclock),
        pos: strOrNull(r.pos),
        root: strOrNull(r.root),
        chars: strOrNull(r.chars),
        block: String(r.block),
        expires: num(r.expires),
        epoch: num(r.epoch),
        seq: num(r.seq),
      }),
    )
    const texts = rows('SELECT * FROM rescue_text').map(
      (r): TextRow => ({
        client: num(r.client),
        clock: num(r.clock),
        start: String(r.start),
        block: String(r.block),
        expires: num(r.expires),
        epoch: num(r.epoch),
      }),
    )
    const done = rows('SELECT * FROM rescue_done ORDER BY client, clock').map(
      (r): DoneRow => ({
        client: num(r.client),
        clock: num(r.clock),
        len: num(r.len),
        expires: num(r.expires),
        seq: num(r.seq),
      }),
    )
    const noted = rows('SELECT * FROM rescue_noted ORDER BY client, clock').map(
      (r): NotedRow => ({ client: num(r.client), clock: num(r.clock), len: num(r.len), seq: num(r.seq) }),
    )
    const meta = rows("SELECT value FROM rescue_meta WHERE key = 'waiting'")[0]
    return { chars, texts, done, noted, waiting: meta ? String(meta.value) : null }
  }

  /** 変わった行だけを書く。呼ぶ側が、部屋の取引の中で呼ぶ。 */
  write(w: RescueWrite): void {
    const s = this.sql
    let n = 0
    let d = 0
    const del = (table: string, keys: { client: number; clock: number }[]) => {
      for (const k of keys) {
        s.exec(`DELETE FROM ${table} WHERE client = ? AND clock = ?`, k.client, k.clock)
        d++
      }
    }
    del('rescue_char', w.charsDel)
    for (const r of w.charsSet) {
      s.exec(
        `INSERT OR REPLACE INTO rescue_char (client, clock, len, mode, tclient, tclock, pos, root, chars, block, expires, epoch, seq)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        r.client,
        r.clock,
        r.len,
        r.mode,
        r.tclient,
        r.tclock,
        r.pos,
        r.root,
        r.chars,
        r.block,
        r.expires,
        r.epoch,
        r.seq,
      )
      n++
    }
    del('rescue_text', w.textsDel)
    for (const r of w.textsSet) {
      s.exec(
        'INSERT OR REPLACE INTO rescue_text (client, clock, start, block, expires, epoch) VALUES (?,?,?,?,?,?)',
        r.client,
        r.clock,
        r.start,
        r.block,
        r.expires,
        r.epoch,
      )
      n++
    }
    del('rescue_done', w.doneDel)
    for (const r of w.doneSet) {
      s.exec(
        'INSERT OR REPLACE INTO rescue_done (client, clock, len, expires, seq) VALUES (?,?,?,?,?)',
        r.client,
        r.clock,
        r.len,
        r.expires,
        r.seq,
      )
      n++
    }
    del('rescue_noted', w.notedDel)
    for (const r of w.notedSet) {
      s.exec(
        'INSERT OR REPLACE INTO rescue_noted (client, clock, len, seq) VALUES (?,?,?,?)',
        r.client,
        r.clock,
        r.len,
        r.seq,
      )
      n++
    }
    if (w.waiting !== undefined) {
      s.exec("INSERT OR REPLACE INTO rescue_meta (key, value) VALUES ('waiting', ?)", w.waiting)
      n++
    }
    this.stats.rowsWritten += n
    this.stats.rowsDeleted += d
    this.stats.flushes++
  }

  /** 行の数（テストと計測）。 */
  counts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const t of TABLES) {
      out[t] = num(this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`).toArray()[0]?.n ?? 0)
    }
    return out
  }
}
