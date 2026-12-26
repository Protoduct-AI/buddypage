// 使った量（バイト）の短い書き方。設定の使用量（shell/settings/usage.tsx）と、左のメニューの保存容量（shell/nav）が使う。
// 設定の画面は後から読む（router.tsx の lazy）ので、メニューが設定の画面ごと読まないよう、ここに置く。

const MIB = 1024 * 1024
const GIB = 1024 * MIB

/** バイトを短く（1 GiB 以上は GiB）。 */
export function formatUsageBytes(n: number): string {
  if (n >= GIB) return `${Math.floor((n / GIB) * 10) / 10} GiB`
  if (n >= MIB) return `${Math.floor((n / MIB) * 10) / 10} MiB`
  if (n >= 1024) return `${Math.ceil(n / 1024)} KiB`
  return `${n} B`
}
