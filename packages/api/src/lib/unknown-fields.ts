// 知らない項目の断り（TC-5。SPEC v08 5章）。MCP の全部の道具と、同じことをする HTTP の書き込みの経路が使う。
//
// - 入力の形は、どの階層も `z.strictObject`（知らない項目を黙って捨てない）。形の確かめで出た
//   「知らない項目」（zod の `unrecognized_keys`）を、ここで拾って、1つの断りにする。
// - 断りの名前は `unknown_field`（HTTP の `onlyFields` と同じ）。状態は 422。**部屋と D1 の中身は変えない**。MCP は
//   範囲の確かめより前（部品の確かめの中）で見つけ、範囲と書き込み止めの後に断る。HTTP は、権限の門と、書く経路の
//   回数の制限（`writeLimit`。断った 422 も1回に数える）の後、書く前に断る。
// - 手間は項目の数に比例（見せる道は5つまで作り、残りは数だけ）。
// - どの項目かは、道の形（`ops[0].preview`）で返す。項目の名前は、長さを切って、英数字と `_` だけ（ほかは `?`）。
//   **送られた値は返さない**（データの枠の決まり: 人やエージェントが書いた文字を、断りの文に写さない）。

import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'

/** 返す項目の数の上限。 */
export const UNKNOWN_FIELDS_MAX = 5

/** 項目の名前を、断りの文に入れてよい形にする（`onlyFields` と同じ決まり）。 */
export const safeFieldName = (key: string): string => key.replace(/[^A-Za-z0-9_]/g, '?').slice(0, 40)

/** zod の issue のうち、ここで見る所だけ（版の違いに強くするため、形は緩く受ける）。 */
interface LooseIssue {
  code?: string
  path?: readonly PropertyKey[]
  keys?: readonly string[]
  errors?: readonly (readonly LooseIssue[])[]
}

function formatPath(path: readonly PropertyKey[]): string {
  let out = ''
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`
    else {
      const name = safeFieldName(String(typeof part === 'symbol' ? '?' : part))
      out += out === '' ? name : `.${name}`
    }
  }
  return out
}

/** 見つけた知らない項目: 見せる道（重なりなし、`UNKNOWN_FIELDS_MAX` まで）と、全部の数。 */
export interface UnknownFields {
  shown: string[]
  total: number
}

/**
 * 見せる道を足す口。**手間は項目の数に比例**（レビュー1回目: 配列の `includes` で重なりを見ると2乗になり、1通に
 * 数十万の項目を入れると CPU を数分使わせられた）。道を作るのは、見せる数に達するまで。その後は数だけ数える。
 */
function collector() {
  const shown = new Set<string>()
  let total = 0
  return {
    /** `count` 個の知らない項目。`name(i)` は i 番目の道（見せる数に達するまでしか呼ばない）。 */
    add(count: number, name: (i: number) => string) {
      total += count
      for (let i = 0; i < count && shown.size < UNKNOWN_FIELDS_MAX; i++) shown.add(name(i))
    },
    result(): UnknownFields | null {
      return total > 0 ? { shown: [...shown], total: Math.max(total, shown.size) } : null
    },
  }
}

/**
 * 確かめの issue から、知らない項目を拾う。無ければ null。`z.union` の中で見つかったもの（`invalid_union` の中）も拾う。
 * 数は、issue ごとの `keys` の数の和（1つの issue の中の名前は重ならない。今の道具の union は「文字か、オブジェクト」と
 * 判別つきの union だけなので、同じ道が2つの枝から数えられることはない）。
 */
export function unknownFieldPaths(issues: readonly LooseIssue[]): UnknownFields | null {
  const found = collector()
  const walk = (list: readonly LooseIssue[], base: readonly PropertyKey[]) => {
    for (const issue of list) {
      const path = [...base, ...(issue.path ?? [])]
      if (issue.code === 'unrecognized_keys') {
        const keys = issue.keys ?? []
        found.add(keys.length, (i) => formatPath([...path, keys[i] as string]))
      } else if (issue.code === 'invalid_union') {
        for (const option of issue.errors ?? []) walk(option, path)
      }
    }
  }
  walk(issues, [])
  return found.result()
}

/** 手で読む本文（zod を通さない経路）の、いちばん上の知らない項目（`allowed` に無いもの）。無ければ null。 */
export function unknownTopFields(body: Record<string, unknown>, allowed: readonly string[]): UnknownFields | null {
  const known = new Set(allowed)
  const unknown: string[] = []
  // 名前を集めるのは見せる数まで（数は全部）。
  let total = 0
  for (const key of Object.keys(body)) {
    if (known.has(key)) continue
    total++
    if (unknown.length < UNKNOWN_FIELDS_MAX) unknown.push(key)
  }
  const found = collector()
  found.add(unknown.length, (i) => safeFieldName(unknown[i] as string))
  const result = found.result()
  return result ? { ...result, total: Math.max(total, result.shown.length) } : null
}

export type UnknownFieldsBody = ApiErrorBody & { fields: string[] }

/** 知らない項目の断りの本文。`what` は「道具」か「経路」。 */
export function unknownFieldsBody(found: UnknownFields, what: 'tool' | 'route'): UnknownFieldsBody {
  const shown = found.shown.slice(0, UNKNOWN_FIELDS_MAX)
  const rest = found.total - shown.length
  const more = rest > 0 ? ` and ${rest} more` : ''
  const fix =
    what === 'tool'
      ? 'Remove them and call again. The input schema of each tool (tools/list) lists every field it takes; ' +
        'get_guide explains them. There is no "preview" or dry run in any tool.'
      : 'Remove them and send again.'
  return {
    ...apiError('unknown_field', `This ${what} does not take: ${shown.join(', ')}${more}. Nothing was changed.`, fix),
    fields: shown,
  }
}

export const UNKNOWN_FIELDS_STATUS = API_STATUS.unprocessable
