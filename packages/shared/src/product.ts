// 製品の名前は、ここ1か所だけに書く（SPEC 12章）。名前は BuddyPage に決まった（2026-11-24、本人。T1-12 で反映）。
// ほかのファイルに名前を直に書かない（`bun run lint` の scripts/check-names.ts が見張る）。
//
// `key` は、Cookie・ヘッダー・ブラウザーの保存のキーに付ける、技術用の短い印。製品の名前とは
// 別にしてあり、名前を変えても変えない（変えると、ログイン中の人が全員ログアウトになる）。

export const PRODUCT = {
  /** 画面と文書に出す名前。パッケージ・フォルダ・ドメインの名前とは別（それらは変えない）。 */
  name: 'BuddyPage',
  /** Cookie・ヘッダー・保存のキーの接頭辞。名前を変えても変えない。 */
  key: 'app',
} as const

/** セッションの Cookie の名前。`__Host-` は「この Host だけ・Secure・Path=/」をブラウザーに守らせる。 */
export const SESSION_COOKIE = `__Host-${PRODUCT.key}_session`

/** ブラウザーの保存（localStorage）のキーを作る。 */
export const storageKey = (name: string): string => `${PRODUCT.key}:${name}`
