// T2a-2: 部屋の土台のメモリーを、Tiptap（エディターの形）の文書で測る（SPEC v05 2章の条件 e）。
//
// 使い方（リポジトリの根から）: bun packages/api/scripts/bench-room-editor.ts [--sizes 0.5,1,2,4.5] [--runs 2] [--out <JSON>]
//
// 何を測るか（workerd = `wrangler dev --local`。T1-4c の計測の Worker `scripts/bench-room/` を、行き先の形 2 で立てる）:
//   - 本物の部屋（ArtifactRoom。エディターの形の検査 `doc/check/` と `@app/editor` を読み込んだもの）に、Tiptap の形の
//     文書を、部屋が作った更新の入口で入れる（確かめる → 保存 → 当てる → 配る。検査も通る）。
//   - 部屋を落として保存から読み込み直し、V8 のヒープ（インスペクターの Runtime.getHeapUsage。ごみ集めの後）を読む:
//     空の部屋（エディターの形の、空の段落1つ）、読み込んだだけ（文書1つ）、小さい書き込みの後（当てられるかを試す写しを含む）。
//   - 小さい書き込み（1文字）1回の時間（検査を含む。呼ぶ側で測る）。
// 文書の形 `frag`: 32人が交互に、平均16文字を、ばらばらの段落に打つ。5回に1回は太字。約6回ごとに新しい段落（ID つき）。
// T2a-0 の `tt-frag`（試作の計測の部屋で測った形）と同じ考えで、こちらは本物の部屋の中で測る。
// 一時ファイル: $TMPDIR/bench-room-editor-*（終わったら消す）。

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addTab, newBlockId, newTabId, tabBody } from '@app/editor'
import * as Y from 'yjs'
import { countStructs } from '../src/room/structs'

const MIB = 1024 * 1024
const API_DIR = join(import.meta.dir, '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'scripts/bench-room/wrangler.jsonc'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback
}
const SIZES = arg('sizes', '0.5,1,2,4.5').split(',').map(Number)
const RUNS = Number(arg('runs', '2'))
const OUT = arg('out', '')
const MAX_STRUCTS = 148_000

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}
const KANA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'
const words = (rand: () => number, n: number) =>
  Array.from({ length: n }, () => KANA[Math.floor(rand() * KANA.length)]).join('')

/** Tiptap の形の文書（タブ1つ。段落は ID つき）を、目当ての大きさまで細切れに書く。 */
function makeFrag(targetBytes: number): { bytes: Uint8Array; structs: number; blocks: number; chars: number } {
  const rand = rng(42)
  const doc = new Y.Doc()
  const tab = newTabId()
  const root = tabBody(doc, tab)
  doc.transact(() => addTab(doc, '', tab))
  const writers = Array.from({ length: 32 }, (_, i) => 1000 + i)
  const texts: Y.XmlText[] = []
  const newBlock = () => {
    const p = new Y.XmlElement('paragraph')
    p.setAttribute('id', newBlockId())
    const t = new Y.XmlText()
    p.insert(0, [t])
    root.insert(root.length, [p])
    texts.push(t)
  }
  newBlock()
  let chars = 0
  let step = 0
  for (;;) {
    doc.clientID = writers[step % writers.length]!
    doc.transact(() => {
      if (rand() < 1 / 6) newBlock()
      const t = texts[Math.floor(rand() * texts.length)]!
      const s = words(rand, 8 + Math.floor(rand() * 17))
      const at = Math.floor(rand() * (t.length + 1))
      if (step % 5 === 0) t.insert(at, s, { bold: {} })
      else t.insert(at, s)
      chars += s.length
    })
    step++
    if (step % 500 === 0) {
      const size = Y.encodeStateAsUpdate(doc).byteLength
      if (size >= targetBytes || countStructs(doc) >= MAX_STRUCTS) break
    }
  }
  return { bytes: Y.encodeStateAsUpdate(doc), structs: countStructs(doc), blocks: texts.length, chars }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

async function startServer(stateDir: string) {
  const port = await freePort()
  const inspector = await freePort()
  const base = `http://127.0.0.1:${port}`
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' }
  const migrate = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    { cwd: API_DIR, env },
  )
  if (migrate.exitCode !== 0) throw new Error(migrate.stderr.toString())
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
  const proc = Bun.spawn(
    [
      WRANGLER,
      'dev',
      '--local',
      '--config',
      CONFIG,
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspector),
      '--persist-to',
      stateDir,
      '--show-interactive-dev-session=false',
      '--log-level',
      'warn',
      '--var',
      `PUBLIC_ORIGIN:${base}`,
      '--var',
      `ROOM_TICKET_SECRET:${secret}`,
      '--var',
      'BENCH_MAX_DOC_MIB:20',
      '--var',
      'BENCH_DOC_RULES_TARGET:2',
    ],
    { cwd: API_DIR, env, stdout: 'pipe', stderr: 'pipe' },
  )
  let log = ''
  const drain = async (s: ReadableStream<Uint8Array>) => {
    const d = new TextDecoder()
    for await (const c of s) log += d.decode(c, { stream: true })
  }
  void drain(proc.stdout)
  void drain(proc.stderr)
  for (let i = 0; ; i++) {
    if (proc.exitCode !== null) throw new Error(`wrangler dev exited: ${log}`)
    try {
      if ((await fetch(`${base}/api/health`)).ok) break
    } catch {}
    if (i > 300) throw new Error(`wrangler dev did not start: ${log}`)
    await sleep(200)
  }
  const targets = (await (await fetch(`http://127.0.0.1:${inspector}/json/list`)).json()) as {
    webSocketDebuggerUrl: string
  }[]
  const ws = new WebSocket(targets[0]!.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r)
    ws.addEventListener('error', j)
  })
  let next = 0
  const waiting = new Map<number, (v: Record<string, unknown>) => void>()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; result?: Record<string, unknown> }
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)?.(m.result ?? {})
      waiting.delete(m.id)
    }
  })
  const cdp = (method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next
      waiting.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  return {
    base,
    cdp,
    logs: () => log,
    stop: async () => {
      ws.close()
      proc.kill()
      await proc.exited
    },
  }
}
type Server = Awaited<ReturnType<typeof startServer>>

async function heapMiB(s: Server): Promise<number> {
  for (let i = 0; i < 2; i++) {
    let done = false
    const p = s.cdp('HeapProfiler.collectGarbage').then(() => {
      done = true
    })
    while (!done) {
      await fetch(`${s.base}/api/health`)
      await Promise.race([p, sleep(50)])
    }
  }
  const r = (await s.cdp('Runtime.getHeapUsage')) as { usedSize: number }
  return r.usedSize / MIB
}

async function op(s: Server, id: string, name: string, body?: Uint8Array) {
  const t0 = performance.now()
  const res = await fetch(`${s.base}/bench/room/${name}?id=${id}`, { method: body ? 'POST' : 'GET', body })
  const r = (await res.json()) as {
    result?: { ok: boolean; reason?: string; detail?: string }
    info?: { store: { rev: number } }
  }
  return { ms: performance.now() - t0, r }
}

async function newDoc(s: Server): Promise<string> {
  const res = await fetch(`${s.base}/bench/cast`, { method: 'POST', body: JSON.stringify({ editors: 0 }) })
  return ((await res.json()) as { doc: string }).doc
}

async function drop(s: Server, id: string) {
  await op(s, id, 'abort')
  await sleep(400)
}

/** 入れた文書の最初の段落へ1文字足す更新（入れた文書の写しの上で作る。部屋はその項目を持っている）。 */
function oneChar(seed: Uint8Array): Uint8Array {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, seed)
  const sv = Y.encodeStateVector(doc)
  const tabs = doc.getArray<Y.Map<unknown>>('tabs').toArray()
  const tab = String(tabs[tabs.length - 1]!.get('id'))
  const first = tabBody(doc, tab).get(0) as Y.XmlElement
  const text = first.get(0) as Y.XmlText
  text.insert(0, 'あ')
  return Y.encodeStateAsUpdate(doc, sv)
}

async function main() {
  const stateDir = mkdtempSync(join(tmpdir(), 'bench-room-editor-'))
  const s = await startServer(stateDir)
  const rows: Record<string, unknown>[] = []
  try {
    // 空の部屋（エディターの形の、空の段落1つ）
    for (let run = 1; run <= RUNS; run++) {
      const id = await newDoc(s)
      const h0 = await heapMiB(s)
      await op(s, id, 'commit', new Uint8Array([0, 0]))
      const h1 = await heapMiB(s)
      rows.push({ shape: 'empty', run, heapBeforeMiB: h0, heapEmptyRoomMiB: h1, roomBaseMiB: h1 - h0 })
      await drop(s, id)
    }
    for (const mib of SIZES) {
      const built = makeFrag(mib * MIB)
      for (let run = 1; run <= RUNS; run++) {
        const id = await newDoc(s)
        const h0 = await heapMiB(s)
        const seeded = await op(s, id, 'commit', built.bytes)
        if (!seeded.r.result?.ok) throw new Error(`seed refused: ${JSON.stringify(seeded.r.result)}\n${s.logs()}`)
        await drop(s, id)
        const hBefore = await heapMiB(s)
        const loaded = await op(s, id, 'load')
        const hLoad = await heapMiB(s)
        // 入れた文書の最初の段落に、1文字足す（部屋の中では、2つ目のタブ）。
        const write = await op(s, id, 'commit', oneChar(built.bytes))
        const hProbe = await heapMiB(s)
        const write2 = await op(s, id, 'commit', oneChar(built.bytes))
        rows.push({
          shape: 'frag',
          mib: built.bytes.byteLength / MIB,
          structs: built.structs,
          blocks: built.blocks,
          chars: built.chars,
          run,
          seedMs: Math.round(seeded.ms),
          loadMs: Math.round(loaded.ms),
          firstWriteMs: Math.round(write.ms),
          secondWriteMs: Math.round(write2.ms),
          writeOk: write.r.result?.ok,
          heapBeforeMiB: hBefore,
          docMiB: hLoad - hBefore,
          docPlusProbeMiB: hProbe - hBefore,
          heapAfterWriteMiB: hProbe,
          perStructBytes: Math.round(((hLoad - hBefore) * MIB) / built.structs),
          heapStartMiB: h0,
        })
        await drop(s, id)
        console.log(JSON.stringify(rows[rows.length - 1]))
      }
    }
  } finally {
    await s.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
  console.table(rows)
  if (OUT) writeFileSync(OUT, JSON.stringify(rows, null, 2))
}

await main()
