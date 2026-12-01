import type { Context } from 'hono'
import type { AppEnv } from '../types'

// 要求に付いた「印」の読み方。CSRF の守り（middleware/csrf.ts）と、ログインの確かめ（auth/person.ts）が、
// 同じ読み方をするために、ここ1か所に置く。
//
// 決まり（SPEC 6.1）:
//   - `Authorization: Bearer <印>` が付いた要求は、ブラウザーが勝手に付ける印（Cookie や、Cloudflare Access が
//     Cookie から作って足すヘッダー）で通さない。Bearer の印だけを見る。
//   - だから、Bearer の付いた書き換えの要求は、Origin を確かめなくてよい（ほかのサイトのページは、
//     Authorization ヘッダーを勝手に付けられない）。Bearer の無い書き換えは、全部 Origin を確かめる。
//   - Bearer でない Authorization（Basic など）は、印として読まない。その要求も、Cookie では通さない。

/** `Authorization` ヘッダーが付いているか（中身や形は問わない）。 */
export function hasAuthorizationHeader(c: Context<AppEnv>): boolean {
  return c.req.header('Authorization') !== undefined
}

/**
 * `Authorization: Bearer <印>` の印。無い・形が違うときは null。
 * 読み方は、ログインの門（app.ts の `bearerToken`）と同じ（auth/request.test.ts が、同じ答えになることを見張る）。
 */
export function bearerOf(c: Context<AppEnv>): string | null {
  const match = /^Bearer[ ]+(\S+)$/i.exec(c.req.header('Authorization') ?? '')
  return match ? match[1] : null
}
