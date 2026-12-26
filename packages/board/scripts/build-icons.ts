// Lucide（lucide-react。web が使っている版）の絵の形から、ボードのアイコンの線の表（src/icons.generated.ts）を作る。
// 開発のときだけ動かす。`cd packages/board && bun run icons`。
//
// ボードは画像の要素を入れない（rules.ts の ELEMENT_TYPES）。だからアイコンは、Excalidraw の「線」（line）の要素の
// 集まりで描く。ここでは、SVG の形（path・circle・rect・line・polyline・polygon・ellipse）を、24×24 の座標の
// 折れ線（点の並び）に直す。曲線と弧は細かく折って、見た目が変わらない範囲で点を間引く（RDP）。
//
// 名前の表（BOARD_ICONS）は、ボードで使う名前 → Lucide の名前。エージェントが覚えやすい短い英語にした。
// 表を変えたら回し直す（test/icons.test.ts が、名前と線の数の上限を見張る）。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const PKG = join(import.meta.dir, '..')
const ROOT = join(PKG, '..', '..')

/** ボードの名前 → Lucide の名前。並びは、案内に出す順（似たものを近くに）。 */
export const BOARD_ICONS: ReadonlyArray<readonly [string, string]> = [
  ['idea', 'lightbulb'],
  ['target', 'target'],
  ['check', 'check'],
  ['check-circle', 'circle-check'],
  ['x', 'x'],
  ['warning', 'triangle-alert'],
  ['info', 'info'],
  ['question', 'circle-question-mark'],
  ['star', 'star'],
  ['heart', 'heart'],
  ['flag', 'flag'],
  ['thumbs-up', 'thumbs-up'],
  ['user', 'user'],
  ['team', 'users'],
  ['chat', 'message-circle'],
  ['mail', 'mail'],
  ['phone', 'phone'],
  ['megaphone', 'megaphone'],
  ['bell', 'bell'],
  ['calendar', 'calendar'],
  ['clock', 'clock'],
  ['rocket', 'rocket'],
  ['chart', 'chart-column'],
  ['trend', 'trending-up'],
  ['money', 'banknote'],
  ['cart', 'shopping-cart'],
  ['gift', 'gift'],
  ['trophy', 'trophy'],
  ['doc', 'file-text'],
  ['folder', 'folder'],
  ['clipboard', 'clipboard-list'],
  ['book', 'book-open'],
  ['pencil', 'pencil'],
  ['search', 'search'],
  ['eye', 'eye'],
  ['settings', 'settings'],
  ['tool', 'wrench'],
  ['puzzle', 'puzzle'],
  ['code', 'code'],
  ['database', 'database'],
  ['cloud', 'cloud'],
  ['link', 'link'],
  ['lock', 'lock'],
  ['key', 'key'],
  ['shield', 'shield'],
  ['globe', 'globe'],
  ['map-pin', 'map-pin'],
  ['compass', 'compass'],
  ['home', 'house'],
  ['building', 'building-2'],
  ['truck', 'truck'],
  ['package', 'package'],
  ['tag', 'tag'],
  ['image', 'image'],
  ['leaf', 'leaf'],
  ['bolt', 'zap'],
  ['smile', 'smile'],
  ['graduation', 'graduation-cap'],
  ['briefcase', 'briefcase'],
  ['refresh', 'refresh-cw'],
]

/** 1つのアイコンの線の数の上限（要素の数が増えすぎないように）。 */
export const MAX_STROKES = 8

type Pt = [number, number]
type Node = [string, Record<string, string>]

function lucideDir(): string {
  const pkg = Bun.resolveSync('lucide-react/package.json', join(ROOT, 'packages', 'web'))
  return join(dirname(pkg), 'dist', 'esm', 'icons')
}

/** Lucide の1つの絵の形を読む。別名のファイル（export { default } from './…'）は、元をたどる。 */
function readNodes(dir: string, name: string): { nodes: Node[]; real: string } {
  const src = readFileSync(join(dir, `${name}.mjs`), 'utf8')
  const alias = /export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/.exec(src)
  if (alias) return readNodes(dir, alias[1]!)
  const m = /const __iconData = (\{[\s\S]*?\n\});/.exec(src)
  if (!m) throw new Error(`Lucide の形が読めない: ${name}`)
  // 形は、キーに引用符の無い JS の値。キーを引用符で囲んで JSON として読む（値の文字列に「:」は出ない）
  const json = m[1]!.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
  const data = JSON.parse(json) as { name: string; size: number; node: Node[] }
  if (data.size !== 24) throw new Error(`24 でない大きさ: ${name}`)
  return { nodes: data.node, real: data.name }
}

// ---- 曲線を折る ----

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** 曲線を折る数（長さに合わせる）。 */
const stepsFor = (len: number) => Math.max(4, Math.min(24, Math.ceil(len / 0.8)))

function cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt[] {
  const n = stepsFor(dist(p0, p1) + dist(p1, p2) + dist(p2, p3))
  const out: Pt[] = []
  for (let i = 1; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ])
  }
  return out
}

function quad(p0: Pt, p1: Pt, p2: Pt): Pt[] {
  const n = stepsFor(dist(p0, p1) + dist(p1, p2))
  const out: Pt[] = []
  for (let i = 1; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    out.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]])
  }
  return out
}

/** SVG の弧（終わりの点で決める形）を、中心で決める形に直して折る（SVG 1.1 の付録 F.6.5）。 */
function arc(p0: Pt, rxIn: number, ryIn: number, rotDeg: number, large: boolean, sweep: boolean, p: Pt): Pt[] {
  if (dist(p0, p) < 1e-9) return []
  let rx = Math.abs(rxIn)
  let ry = Math.abs(ryIn)
  if (rx === 0 || ry === 0) return [p]
  const phi = (rotDeg * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (p0[0] - p[0]) / 2
  const dy = (p0[1] - p[1]) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lambda > 1) {
    rx *= Math.sqrt(lambda)
    ry *= Math.sqrt(lambda)
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  let k = Math.sqrt(Math.max(0, num / den))
  if (large === sweep) k = -k
  const cx1 = (k * rx * y1) / ry
  const cy1 = (-k * ry * x1) / rx
  const cx = cos * cx1 - sin * cy1 + (p0[0] + p[0]) / 2
  const cy = sin * cx1 + cos * cy1 + (p0[1] + p[1]) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
    return a
  }
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
  if (!sweep && dt > 0) dt -= 2 * Math.PI
  if (sweep && dt < 0) dt += 2 * Math.PI
  const n = Math.max(2, Math.ceil((Math.abs(dt) * Math.max(rx, ry)) / 0.8), Math.ceil(Math.abs(dt) / (Math.PI / 12)))
  const out: Pt[] = []
  for (let i = 1; i <= n; i++) {
    const t = t1 + (dt * i) / n
    const ex = rx * Math.cos(t)
    const ey = ry * Math.sin(t)
    out.push([cos * ex - sin * ey + cx, sin * ex + cos * ey + cy])
  }
  out[out.length - 1] = p
  return out
}

function ellipsePts(cx: number, cy: number, rx: number, ry: number): Pt[] {
  const n = Math.max(12, Math.min(40, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / 0.8)))
  const out: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const t = (2 * Math.PI * i) / n
    out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)])
  }
  out[n] = out[0]!
  return out
}

// ---- path の d を読む ----

function tokens(d: string): string[] {
  return d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
}

/** path の d を、折れ線の並びに直す（M で新しい線）。 */
function pathStrokes(d: string): Pt[][] {
  const tk = tokens(d)
  let i = 0
  const strokes: Pt[][] = []
  let cur: Pt[] = []
  let pos: Pt = [0, 0]
  let start: Pt = [0, 0]
  let lastCtrl: Pt | null = null
  let lastCmd = ''
  const isCmd = (s: string | undefined) => s !== undefined && /^[A-Za-z]$/.test(s)
  const n = () => {
    const s = tk[i++]
    if (s === undefined || isCmd(s)) throw new Error(`数が足りない: ${d}`)
    return Number(s)
  }
  // 弧の旗は「0」「1」の1字で、間に区切りが無いことがある（"a1 1 0 011 1"）
  const flag = () => {
    const s = tk[i]!
    if (s.length > 1 && (s[0] === '0' || s[0] === '1')) {
      tk[i] = s.slice(1)
      return s[0] === '1'
    }
    i++
    return s === '1'
  }
  const flush = () => {
    if (cur.length > 0) strokes.push(cur)
    cur = []
  }
  let cmd = ''
  while (i < tk.length) {
    if (isCmd(tk[i])) cmd = tk[i++]!
    else if (cmd === 'M') cmd = 'L'
    else if (cmd === 'm') cmd = 'l'
    const rel = cmd === cmd.toLowerCase()
    const ox = rel ? pos[0] : 0
    const oy = rel ? pos[1] : 0
    switch (cmd.toUpperCase()) {
      case 'M': {
        flush()
        pos = [ox + n(), oy + n()]
        start = pos
        cur = [pos]
        lastCtrl = null
        break
      }
      case 'L': {
        pos = [ox + n(), oy + n()]
        cur.push(pos)
        lastCtrl = null
        break
      }
      case 'H': {
        pos = [(rel ? pos[0] : 0) + n(), pos[1]]
        cur.push(pos)
        lastCtrl = null
        break
      }
      case 'V': {
        pos = [pos[0], (rel ? pos[1] : 0) + n()]
        cur.push(pos)
        lastCtrl = null
        break
      }
      case 'C': {
        const c1: Pt = [ox + n(), oy + n()]
        const c2: Pt = [ox + n(), oy + n()]
        const p: Pt = [ox + n(), oy + n()]
        cur.push(...cubic(pos, c1, c2, p))
        lastCtrl = c2
        pos = p
        break
      }
      case 'S': {
        const c1: Pt = lastCtrl && /[CcSs]/.test(lastCmd) ? [2 * pos[0] - lastCtrl[0], 2 * pos[1] - lastCtrl[1]] : pos
        const c2: Pt = [ox + n(), oy + n()]
        const p: Pt = [ox + n(), oy + n()]
        cur.push(...cubic(pos, c1, c2, p))
        lastCtrl = c2
        pos = p
        break
      }
      case 'Q': {
        const c: Pt = [ox + n(), oy + n()]
        const p: Pt = [ox + n(), oy + n()]
        cur.push(...quad(pos, c, p))
        lastCtrl = c
        pos = p
        break
      }
      case 'T': {
        const c: Pt = lastCtrl && /[QqTt]/.test(lastCmd) ? [2 * pos[0] - lastCtrl[0], 2 * pos[1] - lastCtrl[1]] : pos
        const p: Pt = [ox + n(), oy + n()]
        cur.push(...quad(pos, c, p))
        lastCtrl = c
        pos = p
        break
      }
      case 'A': {
        const rx = n()
        const ry = n()
        const rot = n()
        const large = flag()
        const sweep = flag()
        const p: Pt = [ox + n(), oy + n()]
        cur.push(...arc(pos, rx, ry, rot, large, sweep, p))
        pos = p
        lastCtrl = null
        break
      }
      case 'Z': {
        cur.push(start)
        pos = start
        flush()
        cur = [pos]
        lastCtrl = null
        break
      }
      default:
        throw new Error(`知らない命令 ${cmd}: ${d}`)
    }
    lastCmd = cmd
  }
  flush()
  return strokes.filter((s) => s.length > 1 || strokes.length === 1)
}

function rectStrokes(a: Record<string, string>): Pt[][] {
  const x = Number(a.x ?? 0)
  const y = Number(a.y ?? 0)
  const w = Number(a.width)
  const h = Number(a.height)
  const r = Math.min(Number(a.rx ?? a.ry ?? 0), w / 2, h / 2)
  if (r <= 0)
    return [
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
        [x, y],
      ],
    ]
  const d = `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  return pathStrokes(d)
}

function nodeStrokes([tag, a]: Node): Pt[][] {
  switch (tag) {
    case 'path':
      return pathStrokes(a.d!)
    case 'circle':
      return [ellipsePts(Number(a.cx), Number(a.cy), Number(a.r), Number(a.r))]
    case 'ellipse':
      return [ellipsePts(Number(a.cx), Number(a.cy), Number(a.rx), Number(a.ry))]
    case 'rect':
      return rectStrokes(a)
    case 'line':
      return [
        [
          [Number(a.x1), Number(a.y1)],
          [Number(a.x2), Number(a.y2)],
        ],
      ]
    case 'polyline':
    case 'polygon': {
      const nums = (a.points ?? '')
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number)
      const pts: Pt[] = []
      for (let k = 0; k + 1 < nums.length; k += 2) pts.push([nums[k]!, nums[k + 1]!])
      if (tag === 'polygon' && pts.length > 0) pts.push(pts[0]!)
      return [pts]
    }
    default:
      throw new Error(`知らない形 ${tag}`)
  }
}

// ---- 間引きと点 ----

/** RDP（Ramer–Douglas–Peucker）。eps は 24×24 の座標で。 */
function simplify(pts: Pt[], eps: number): Pt[] {
  if (pts.length <= 2) return pts
  const a = pts[0]!
  const b = pts[pts.length - 1]!
  let worst = -1
  let at = 0
  const len = dist(a, b)
  for (let k = 1; k < pts.length - 1; k++) {
    const p = pts[k]!
    const d = len < 1e-9 ? dist(p, a) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len
    if (d > worst) {
      worst = d
      at = k
    }
  }
  if (worst <= eps) return [a, b]
  return [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)]
}

/** 点（長さがほぼ 0 の線。"h.01" など）は、小さな丸に替える（線の太さで塗りつぶしの点に見える）。 */
function dotOrLine(pts: Pt[]): Pt[] {
  let len = 0
  for (let k = 1; k < pts.length; k++) len += dist(pts[k - 1]!, pts[k]!)
  if (len >= 0.2) return pts
  const c = pts[0]!
  return ellipsePts(c[0], c[1], 0.5, 0.5).filter((_, k) => k % 2 === 0 || k === 0)
}

const round = (v: number) => Math.round(v * 100) / 100

function iconStrokes(nodes: Node[]): number[][] {
  const out: number[][] = []
  for (const node of nodes)
    for (const s of nodeStrokes(node)) {
      const pts = simplify(dotOrLine(s), 0.08)
      const dedup: Pt[] = []
      for (const p of pts) {
        const q: Pt = [round(p[0]), round(p[1])]
        const last = dedup[dedup.length - 1]
        if (!last || last[0] !== q[0] || last[1] !== q[1]) dedup.push(q)
      }
      if (dedup.length < 2) continue
      out.push(dedup.flat())
    }
  return out
}

// ---- 書き出し ----

function main() {
  const dir = lucideDir()
  const version = JSON.parse(readFileSync(join(dirname(dirname(dirname(dir))), 'package.json'), 'utf8')).version
  const names = new Set<string>()
  const lines: string[] = []
  let totalStrokes = 0
  for (const [board, lucide] of BOARD_ICONS) {
    if (names.has(board)) throw new Error(`名前が2つ: ${board}`)
    names.add(board)
    const { nodes, real } = readNodes(dir, lucide)
    const strokes = iconStrokes(nodes)
    if (strokes.length === 0 || strokes.length > MAX_STROKES)
      throw new Error(`線の数が範囲の外: ${board} (${real}) ${strokes.length}`)
    totalStrokes += strokes.length
    lines.push(`  // ${real}`)
    lines.push(`  ${JSON.stringify(board)}: ${JSON.stringify(strokes)},`)
  }
  const header = `// 作ったファイル。手で直さない。packages/board/scripts/build-icons.ts（\`bun run icons\`）で作り直す。
// 形は Lucide（lucide-react ${version}）の絵を、24×24 の座標の折れ線に直したもの。1つの配列が1本の線で、
// [x0, y0, x1, y1, …] の並び。アイコン ${BOARD_ICONS.length} 個、線 ${totalStrokes} 本。
//
// Lucide の決まり（ISC License）:
//   Copyright (c) 2026 Lucide Icons and Contributors
//
//   Permission to use, copy, modify, and/or distribute this software for any
//   purpose with or without fee is hereby granted, provided that the above
//   copyright notice and this permission notice appear in all copies.
//
//   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
//   WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
//   MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
//   ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
//   WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
//   ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
//   OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
//
// Feather から来た絵（この中では calendar, check, clock, code, compass, database, info, key, link, lock,
// search, smile, target, x、warning の元の triangle-alert（もとは alert-triangle）と、
// help-circle の元の circle-question-mark）は、MIT License:
//   Copyright (c) 2013-present Cole Bemis
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

/** 作った元の Lucide の版。 */
export const ICON_SOURCE_VERSION = ${JSON.stringify(version)}

/** アイコンの名前 → 線（24×24 の座標の [x0, y0, x1, y1, …]）。並びは案内に出す順。 */
export const ICON_STROKES = {
${lines.join('\n')}
} as const satisfies Record<string, readonly (readonly number[])[]>
`
  const out = join(PKG, 'src', 'icons.generated.ts')
  writeFileSync(out, header)
  console.log(`${out}: ${BOARD_ICONS.length} icons, ${totalStrokes} strokes`)
}

if (import.meta.main) main()
