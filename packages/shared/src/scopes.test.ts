import { describe, expect, test } from 'bun:test'
import {
  API_KEY_ONLY_SCOPE,
  API_KEY_SCOPES,
  type ApiKeyScope,
  DEFAULT_API_KEY_SCOPES,
  OAUTH_ONLY_SCOPE,
  OAUTH_SCOPES,
  type OAuthScope,
  SCOPES,
  type Scope,
  isApiKeyScope,
  isOAuthScope,
  isScope,
} from './index'

describe('scopes (SPEC 7.3)', () => {
  test('the vocabulary is exactly the six words of the SPEC, each once (comments:reply: T2b-2, SPEC v06 R1)', () => {
    expect(SCOPES).toEqual([
      'artifacts:read',
      'artifacts:write',
      'comments:reply',
      'sharing:write',
      'artifacts:delete',
      'offline_access',
    ])
    expect(new Set(SCOPES).size).toBe(SCOPES.length)
  })

  test('an API key can hold read, write, reply, sharing and delete — never offline_access', () => {
    expect(API_KEY_SCOPES).toEqual([
      'artifacts:read',
      'artifacts:write',
      'comments:reply',
      'sharing:write',
      'artifacts:delete',
    ])
    expect((API_KEY_SCOPES as readonly string[]).includes('offline_access')).toBe(false)
  })

  test('OAuth consent can offer read, write, reply, sharing and offline_access — never delete', () => {
    expect(OAUTH_SCOPES).toEqual([
      'artifacts:read',
      'artifacts:write',
      'comments:reply',
      'sharing:write',
      'offline_access',
    ])
    expect((OAUTH_SCOPES as readonly string[]).includes('artifacts:delete')).toBe(false)
  })

  test('the two lists differ only by the one word each side owns, and together cover the vocabulary', () => {
    expect(API_KEY_ONLY_SCOPE).toBe('artifacts:delete')
    expect(OAUTH_ONLY_SCOPE).toBe('offline_access')
    expect(API_KEY_SCOPES.filter((s) => !(OAUTH_SCOPES as readonly string[]).includes(s))).toEqual(['artifacts:delete'])
    expect(OAUTH_SCOPES.filter((s) => !(API_KEY_SCOPES as readonly string[]).includes(s))).toEqual(['offline_access'])
    expect([...new Set([...API_KEY_SCOPES, ...OAUTH_SCOPES])].sort()).toEqual([...SCOPES].sort())
  })

  test('a new API key defaults to read and write only (comments:reply is never a default)', () => {
    expect(DEFAULT_API_KEY_SCOPES).toEqual(['artifacts:read', 'artifacts:write'])
    for (const scope of DEFAULT_API_KEY_SCOPES) expect(isApiKeyScope(scope)).toBe(true)
  })

  test('isScope accepts every word and nothing else', () => {
    for (const scope of SCOPES) expect(isScope(scope)).toBe(true)
    const unknown = [
      'read',
      'artifacts:Read',
      'ARTIFACTS:READ',
      ' artifacts:read',
      'artifacts:read ',
      'artifacts:read artifacts:write',
      'artifacts:*',
      'artifacts:admin',
      'sharing:read',
      'comments:write',
      'comments:Reply',
      'comment:reply',
      'openid',
      '*',
      '',
      'constructor',
      '__proto__',
      'toString',
    ]
    for (const value of unknown) expect([value, isScope(value)]).toEqual([value, false])
    for (const value of [undefined, null, 0, 1, true, {}, [], ['artifacts:read'], Symbol('artifacts:read')]) {
      expect(isScope(value)).toBe(false)
    }
  })

  test('isApiKeyScope and isOAuthScope each refuse the other side’s word and every unknown word', () => {
    expect(isApiKeyScope('artifacts:delete')).toBe(true)
    expect(isApiKeyScope('offline_access')).toBe(false)
    expect(isOAuthScope('offline_access')).toBe(true)
    expect(isOAuthScope('artifacts:delete')).toBe(false)
    for (const value of ['read', 'artifacts:admin', '', null, undefined, 3]) {
      expect(isApiKeyScope(value)).toBe(false)
      expect(isOAuthScope(value)).toBe(false)
    }
  })

  test('the checks narrow the type (compile-time: this package type-checks its tests)', () => {
    const fromRequest: unknown = 'sharing:write'
    if (!isScope(fromRequest)) throw new Error('expected a scope')
    const scope: Scope = fromRequest
    const forKey: ApiKeyScope = 'artifacts:delete'
    const forOAuth: OAuthScope = 'offline_access'
    // @ts-expect-error 知らない言葉は書けない
    const unknownWord: Scope = 'artifacts:admin'
    // @ts-expect-error OAuth に delete は書けない
    const oauthDelete: OAuthScope = 'artifacts:delete'
    // @ts-expect-error API キーに offline_access は書けない
    const keyOffline: ApiKeyScope = 'offline_access'
    expect([scope, forKey, forOAuth, unknownWord, oauthDelete, keyOffline].length).toBe(6)
  })
})
