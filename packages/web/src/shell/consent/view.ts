// 同意の画面の中身（T1-8a1）。サーバー（packages/api の oauth/consent.ts）が、この画面の HTML に
// `<script type="application/json" id="oauth-consent-data">` として埋めて返す。形は packages/api の
// oauth/consent-view.ts と同じ。**受け取った値は、形を確かめてから使う**（壊れていれば、使わない）。

import { OAUTH_SCOPES, type OAuthScope, isOAuthScope } from '@app/shared'

export const CONSENT_DATA_ELEMENT_ID = 'oauth-consent-data'

export const CONSENT_ERROR_CODES = [
  'invalid_request',
  'expired',
  'scope_not_shown',
  'unavailable',
  'maintenance',
  'rate_limited',
  'signup_closed',
  'signup_limited',
  'deletion_pending',
  'terms_required',
] as const
export type ConsentErrorCode = (typeof CONSENT_ERROR_CODES)[number]

export type ConsentView =
  | {
      kind: 'consent'
      handle: string
      client: { name: string; domain: string | null }
      redirectHost: string
      redirectIsLoopback: boolean
      scopes: OAuthScope[]
      person: { name: string | null; email: string | null }
      expiresAt: number
    }
  | { kind: 'signin' }
  | { kind: 'error'; code: ConsentErrorCode }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

/** 受け取った値を、画面の中身として読む。形が違えば null。 */
export function parseConsentView(value: unknown): ConsentView | null {
  if (!isRecord(value)) return null
  if (value.kind === 'signin') return { kind: 'signin' }
  if (value.kind === 'error') {
    return (CONSENT_ERROR_CODES as readonly unknown[]).includes(value.code)
      ? { kind: 'error', code: value.code as ConsentErrorCode }
      : null
  }
  if (value.kind !== 'consent') return null
  const { handle, client, redirectHost, redirectIsLoopback, scopes, person, expiresAt } = value
  if (!isText(handle) || !isRecord(client) || !isText(client.name) || !isTextOrNull(client.domain)) return null
  if (!isText(redirectHost) || typeof redirectIsLoopback !== 'boolean') return null
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every(isOAuthScope)) return null
  if (!isRecord(person) || !isTextOrNull(person.name) || !isTextOrNull(person.email)) return null
  if (typeof expiresAt !== 'number') return null
  // 並びは、言葉の決まった順（読む → 書く → 共有 → 離れている間も）。
  const ordered = OAUTH_SCOPES.filter((s) => scopes.includes(s))
  return {
    kind: 'consent',
    handle,
    client: { name: client.name, domain: client.domain },
    redirectHost,
    redirectIsLoopback,
    scopes: ordered,
    person: { name: person.name, email: person.email },
    expiresAt,
  }
}

/** 画面の HTML に埋めてある中身を読む。無い・壊れているときは null。 */
export function readConsentView(doc: Document = document): ConsentView | null {
  const text = doc.getElementById(CONSENT_DATA_ELEMENT_ID)?.textContent
  if (!text) return null
  try {
    return parseConsentView(JSON.parse(text))
  } catch {
    return null
  }
}
