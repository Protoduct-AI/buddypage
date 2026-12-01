// 「誰か」の型の、コンパイルのときの確かめ（`bun run typecheck` が読む。束には入らない）。
// src の中のテストは型の検査の対象外なので、型で守る決まりは、このファイルで見張る。
// `@ts-expect-error` の行は「ここは型のエラーになるはず」の印。エラーにならなくなったら、検査が落ちる。

import { API_KEY_SCOPES, DEFAULT_API_KEY_SCOPES, OAUTH_SCOPES } from '@app/shared'
import type { ApiKeyPerson, OAuthPerson, Person, PersonResult, SessionPerson } from './types'

// --- 書ける形 ---
export const session: Person = { via: 'session', userId: 'u-1', loginProvider: 'access' }
const key: Pick<ApiKeyPerson, 'scopes' | 'credentialId'> = { scopes: ['artifacts:read'], credentialId: 'key-1' }
const grant: Pick<OAuthPerson, 'scopes' | 'credentialId'> = { scopes: ['artifacts:read'], credentialId: 'grant-1' }
const u = { userId: 'u-1' }
export const apiKey: Person = { via: 'api_key', ...u, ...key }
export const oauth: Person = { via: 'oauth', ...u, ...grant, clientId: 'client-1' }
// 権限の言葉（@app/shared の scopes.ts）。API キーは削除を持てる。OAuth は更新券を持てる。
export const keyAll: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: [...API_KEY_SCOPES] }
export const keyDelete: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: ['artifacts:delete'] }
export const keyDefault: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: DEFAULT_API_KEY_SCOPES }
export const oauthAll: Person = { via: 'oauth', ...u, credentialId: 'g', clientId: 'c', scopes: [...OAUTH_SCOPES] }
export const oauthOffline: Person = { via: 'oauth', ...u, credentialId: 'g', clientId: 'c', scopes: ['offline_access'] }

// --- 書けない形（あり得ない組み合わせ）。1つを1行に収める（印は、すぐ下の行にだけ効く） ---
// @ts-expect-error セッションには、ログインの提供元が要る
export const bad01: Person = { via: 'session', ...u }
// @ts-expect-error セッションに、範囲は付けられない（人としての全部）
export const bad02: Person = { via: 'session', ...u, loginProvider: 'clerk', scopes: ['artifacts:read'] }
// @ts-expect-error セッションに、認証情報の ID は付けられない
export const bad03: Person = { via: 'session', ...u, loginProvider: 'clerk', credentialId: 'x' }
// @ts-expect-error セッションに、クライアントの ID は付けられない
export const bad04: Person = { via: 'session', ...u, loginProvider: 'clerk', clientId: 'c' }
// @ts-expect-error ログインの提供元は、決まった2つの値だけ（login-providers.ts）
export const bad05: Person = { via: 'session', ...u, loginProvider: 'google' }
// @ts-expect-error API キーには、範囲と ID が要る
export const bad06: Person = { via: 'api_key', ...u }
// @ts-expect-error API キーには、ID が要る
export const bad07: Person = { via: 'api_key', ...u, scopes: [] }
// @ts-expect-error API キーに、ログインの提供元は付けられない
export const bad08: Person = { via: 'api_key', ...u, ...key, loginProvider: 'access' }
// @ts-expect-error API キーに、クライアントの ID は付けられない
export const bad09: Person = { via: 'api_key', ...u, ...key, clientId: 'c' }
// @ts-expect-error OAuth には、クライアントの ID が要る
export const bad10: Person = { via: 'oauth', ...u, ...grant }
// @ts-expect-error OAuth に、ログインの提供元は付けられない
export const bad11: Person = { via: 'oauth', ...u, ...grant, clientId: 'c', loginProvider: 'clerk' }
// @ts-expect-error 知らない道は書けない
export const bad12: Person = { via: 'cli', ...u }
// @ts-expect-error 組織は入れない（権限の関数が、所属から引く）
export const bad13: Person = { via: 'session', userId: 'u-1', loginProvider: 'access', orgId: 'o-1' }
// @ts-expect-error 「誰か」には、利用者の ID が要る
export const bad14: Person = { via: 'session', loginProvider: 'access' }

// --- 書けない形（権限の言葉） ---
// @ts-expect-error API キーに、知らない言葉は書けない
export const bad15: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: ['read'] }
// @ts-expect-error OAuth に、知らない言葉は書けない
export const bad16: Person = { via: 'oauth', ...u, credentialId: 'g', clientId: 'c', scopes: ['artifacts:admin'] }
// @ts-expect-error OAuth に、削除（artifacts:delete）は書けない。API キーだけ
export const bad17: Person = { via: 'oauth', ...u, credentialId: 'g', clientId: 'c', scopes: ['artifacts:delete'] }
// @ts-expect-error API キーに、更新券（offline_access）は書けない。OAuth だけ
export const bad18: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: ['offline_access'] }
// @ts-expect-error 文字の並び（string[]）は、そのままでは範囲にならない。isApiKeyScope で確かめてから入れる
export const bad19: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: ['artifacts:read'] as string[] }
// @ts-expect-error OAuth 用の並びを、API キーには入れられない（offline_access が混ざる）
export const bad20: Person = { via: 'api_key', ...u, credentialId: 'k', scopes: OAUTH_SCOPES }
// @ts-expect-error API キー用の並びを、OAuth には入れられない（artifacts:delete が混ざる）
export const bad21: Person = { via: 'oauth', ...u, credentialId: 'g', clientId: 'c', scopes: API_KEY_SCOPES }

// --- via で分けると、その道の項目だけが読める ---
export function describe(person: Person): string {
  switch (person.via) {
    case 'session': {
      const p: SessionPerson = person
      return `${p.userId} via ${p.loginProvider}`
    }
    case 'api_key': {
      const p: ApiKeyPerson = person
      return `${p.userId} key ${p.credentialId} [${p.scopes.join(' ')}]`
    }
    case 'oauth': {
      const p: OAuthPerson = person
      return `${p.userId} client ${p.clientId} grant ${p.credentialId} [${p.scopes.join(' ')}]`
    }
    default: {
      // 道を足したのに、ここを直し忘れると、型のエラーになる。
      const never: never = person
      return never
    }
  }
}

// --- 確かめた結果 ---
export const passed: PersonResult = { ok: true, person: session }
export const anonymous: PersonResult = { ok: false, reason: 'anonymous' }
export const unavailable: PersonResult = { ok: false, reason: 'unavailable', detail: 'jwks_fetch_failed' }
// @ts-expect-error 「確かめられない」には、記録用の印が要る
export const unavailableWithoutDetail: PersonResult = { ok: false, reason: 'unavailable' }
// @ts-expect-error 通したのに「誰か」が無い、は書けない
export const passedWithoutPerson: PersonResult = { ok: true }
