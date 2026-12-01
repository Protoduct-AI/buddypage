import type { Doc } from 'yjs'

/**
 * 文書の構造（Yjs の Item・GC）の数（SPEC v03 6.1 の構造の数の上限）。利用者ごとの構造の並びの長さを足すだけ
 * なので、手間は構造の数ではなく利用者の数に比例する（打鍵ごとに数えてよい）。
 */
export function countStructs(doc: Doc): number {
  let total = 0
  for (const structs of doc.store.clients.values()) total += structs.length
  return total
}
