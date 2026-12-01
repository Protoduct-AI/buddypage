// 権限の言葉（SPEC 7.3「権限の言葉」）。API キーの範囲と、OAuth（MCP）の同意の言葉は、同じ言葉を使う。
// 「誰か」（packages/api/src/types.ts の Person）の `scopes` は、ここの型。書き間違いに、型で気づける。
//
// 言葉は、このファイルの SCOPES の1か所だけに書く。言葉を足す・変えるときは、仕様設計に言う。

/** 権限の言葉の全部。 */
export const SCOPES = [
  /** 読む。文書を読む道具は、この言葉への同意が必須。 */
  'artifacts:read',
  /** 本文を書く・作る。 */
  'artifacts:write',
  /**
   * 返信だけ（T2b-2。SPEC v06 R1）。エージェントに送られたスレッドへの返信と、そのスレッドを解決にすることだけ
   * （`comment.answer`。`artifacts:write` でも通る）。本文・新しいスレッド・自分のコメントの直し・消し・質問・画像・版・
   * 複製・ピンは通さない。これだけでは何も読めない（読むのは `artifacts:read`）。既定の範囲には入れない。前からの
   * 鍵と許可には、勝手に付かない（保存してある範囲の言葉だけが効く）。
   */
  'comments:reply',
  /** 共有を変える。広げるときは、人の承認つき。 */
  'sharing:write',
  /** ごみ箱へ入れる。**API キーだけ**が持てる（エージェントからは消せない。SPEC 7.1）。 */
  'artifacts:delete',
  /** 更新券。**OAuth だけ**。 */
  'offline_access',
] as const

export type Scope = (typeof SCOPES)[number]

/** API キーだけが持てる言葉。OAuth の同意の画面には出さない。 */
export const API_KEY_ONLY_SCOPE = 'artifacts:delete' satisfies Scope
/** OAuth だけが持てる言葉。API キーには付けられない。 */
export const OAUTH_ONLY_SCOPE = 'offline_access' satisfies Scope

/** API キーが持てる言葉（読む／書く／共有／削除）。`offline_access` は書けない。 */
export type ApiKeyScope = Exclude<Scope, typeof OAUTH_ONLY_SCOPE>
/** OAuth の同意の画面に出せる言葉。`artifacts:delete` は書けない。 */
export type OAuthScope = Exclude<Scope, typeof API_KEY_ONLY_SCOPE>

/** 受け取った値が、権限の言葉かどうか。知らない言葉・大文字と小文字の違い・前後の空白は通さない。 */
export function isScope(value: unknown): value is Scope {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value)
}

/** API キーが持てる言葉かどうか。 */
export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return isScope(value) && value !== OAUTH_ONLY_SCOPE
}

/** OAuth の同意の画面に出せる言葉かどうか。 */
export function isOAuthScope(value: unknown): value is OAuthScope {
  return isScope(value) && value !== API_KEY_ONLY_SCOPE
}

/** API キーが持てる言葉の並び（SCOPES の順）。 */
export const API_KEY_SCOPES: readonly ApiKeyScope[] = SCOPES.filter(isApiKeyScope)
/** OAuth の同意の画面に出せる言葉の並び（SCOPES の順）。 */
export const OAUTH_SCOPES: readonly OAuthScope[] = SCOPES.filter(isOAuthScope)

/** API キーの既定の範囲: 読むと書くだけ。共有と削除は、作る人が選んだときだけ（SPEC 7.3）。 */
export const DEFAULT_API_KEY_SCOPES: readonly ApiKeyScope[] = ['artifacts:read', 'artifacts:write']
