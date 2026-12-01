import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const ROOT = join(import.meta.dir, '..', '..')

const SKIP_DIRS = new Set(['node_modules', 'dist', '.wrangler', '.wrangler-shared', '.git', '.bundle-check'])

/** `dir`（リポジトリの根からの道）の下のファイルを、根からの道で返す。無ければ空。 */
export function walk(dir: string, keep: (path: string) => boolean = () => true): string[] {
  const out: string[] = []
  const start = join(ROOT, dir)
  const visit = (abs: string) => {
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(abs)
    } catch {
      return
    }
    if (stat.isFile()) {
      const rel = relative(ROOT, abs)
      if (keep(rel)) out.push(rel)
      return
    }
    if (!stat.isDirectory()) return
    for (const name of readdirSync(abs).sort()) {
      if (SKIP_DIRS.has(name)) continue
      visit(join(abs, name))
    }
  }
  visit(start)
  return out
}

/** コメントを空白に置き換える（行と桁はそのまま）。`//`、`/* … *​/`、HTML の `<!-- … -->` を見る。
 *  文字列の中の `//`（URL など）は、コメントにしない。 */
export function stripComments(text: string): string {
  let out = ''
  let i = 0
  let quote: string | null = null
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < text.length) {
    const ch = text[i]
    if (quote) {
      out += ch
      if (ch === '\\') {
        out += text[i + 1] ?? ''
        i += 2
        continue
      }
      if (ch === quote || (quote !== '`' && ch === '\n')) quote = null
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += ch
      i++
      continue
    }
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i)
      const stop = end === -1 ? text.length : end
      out += blank(text.slice(i, stop))
      i = stop
      continue
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      const stop = end === -1 ? text.length : end + 2
      out += blank(text.slice(i, stop))
      i = stop
      continue
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      const stop = end === -1 ? text.length : end + 3
      out += blank(text.slice(i, stop))
      i = stop
      continue
    }
    out += ch
    i++
  }
  return out
}
