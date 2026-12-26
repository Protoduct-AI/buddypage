import { describe, expect, test } from 'bun:test'
import {
  API_STATUS,
  ARTIFACT_ROLES,
  CLOSE_CODES,
  LIMITS,
  PRODUCT,
  RATE_CLOSE_CODE,
  RATE_RETRY_MAX_MS,
  SEND_WINDOW_MAX_MS,
  SESSION_COOKIE,
  SHARE_ROLES,
  apiError,
  capacityLevelOf,
  closeAction,
  isApiErrorBody,
  isFullRejection,
  parseRoomMessage,
  rejectAction,
  storageKey,
} from './index'

describe('product', () => {
  test('the technical key is independent of the display name', () => {
    expect(PRODUCT.key).toMatch(/^[a-z][a-z0-9]*$/)
    expect(SESSION_COOKIE).toBe(`__Host-${PRODUCT.key}_session`)
    expect(storageKey('theme')).toBe(`${PRODUCT.key}:theme`)
  })

  test('the session cookie keeps the __Host- prefix (host-only, Secure, Path=/)', () => {
    expect(SESSION_COOKIE.startsWith('__Host-')).toBe(true)
  })
})

describe('roles', () => {
  test('share roles are ordered weakest first and never include owner', () => {
    expect(SHARE_ROLES).toEqual(['viewer', 'commenter', 'editor'])
    expect((SHARE_ROLES as readonly string[]).includes('owner')).toBe(false)
    expect(ARTIFACT_ROLES.at(-1)).toBe('owner')
  })
})

describe('errors', () => {
  test('apiError builds the { error, message, fix } body and omits an absent fix', () => {
    expect(apiError('conflict', 'changed')).toEqual({ error: 'conflict', message: 'changed' })
    expect(apiError('conflict', 'changed', 'reload')).toEqual({ error: 'conflict', message: 'changed', fix: 'reload' })
  })

  test('isApiErrorBody accepts the shape and rejects everything else', () => {
    expect(isApiErrorBody({ error: 'x', message: 'y' })).toBe(true)
    expect(isApiErrorBody({ error: 'x', message: 'y', fix: 'z' })).toBe(true)
    expect(isApiErrorBody({ error: 'x' })).toBe(false)
    expect(isApiErrorBody({ error: 'x', message: 'y', fix: 1 })).toBe(false)
    expect(isApiErrorBody(null)).toBe(false)
    expect(isApiErrorBody('error')).toBe(false)
  })

  test('status codes match SPEC 6.1', () => {
    expect(API_STATUS).toEqual({
      unauthorized: 401,
      forbidden: 403,
      notFound: 404,
      conflict: 409,
      tooLarge: 413,
      unprocessable: 422,
      tooMany: 429,
      unavailable: 503,
    })
  })
})

describe('close codes and limits (SPEC 6.1, 6.2)', () => {
  // SPEC 6.1・6.2 の5つと、TC-2（SPEC v07 6.5「古い世代の同期は断る」）の 4409。
  test('close codes are the ones the SPEC names', () => {
    expect(CLOSE_CODES).toEqual({
      roleChanged: 4401,
      forbidden: 4403,
      saveFailed: 4500,
      authzUnavailable: 4503,
      tooLarge: 1009,
      generation: 4409,
    })
  })

  test('an artifact stays under the 32 MiB ceiling and a row under the artifact', () => {
    expect(LIMITS.artifactBytes).toBeLessThan(32 * 1024 * 1024)
    expect(LIMITS.roomRowBytes).toBeLessThan(LIMITS.artifactBytes)
  })
})

describe('the send window in the hello (TY-1)', () => {
  const hello = {
    type: 'hello',
    role: 'editor',
    canEdit: true,
    kind: 'doc',
    rulesVersion: 2,
    rulesOk: true,
    frozen: false,
    rev: 3,
    generation: 0,
  } as const
  test('keeps a well formed window, and a hello without one stays as before', () => {
    expect(parseRoomMessage(JSON.stringify({ ...hello, sendWindowMs: 500 }))).toEqual({ ...hello, sendWindowMs: 500 })
    expect(parseRoomMessage(JSON.stringify({ ...hello, sendWindowMs: 0 }))).toEqual({ ...hello, sendWindowMs: 0 })
    expect(parseRoomMessage(JSON.stringify(hello))).toEqual(hello)
  })
  test('drops a window of the wrong shape but still takes the hello', () => {
    for (const bad of [-1, 1.5, '500', SEND_WINDOW_MAX_MS + 1, null]) {
      expect(parseRoomMessage(JSON.stringify({ ...hello, sendWindowMs: bad }))).toEqual(hello)
    }
  })
})

describe('the rate refusal (TY-2)', () => {
  test('write-rejected rate carries a wait; a bad wait is dropped but the refusal is kept', () => {
    expect(parseRoomMessage('{"type":"write-rejected","reason":"rate","retryAfterMs":900}')).toEqual({
      type: 'write-rejected',
      reason: 'rate',
      retryAfterMs: 900,
    })
    for (const bad of [-1, 1.5, '900', RATE_RETRY_MAX_MS + 1, null]) {
      expect(parseRoomMessage(JSON.stringify({ type: 'write-rejected', reason: 'rate', retryAfterMs: bad }))).toEqual({
        type: 'write-rejected',
        reason: 'rate',
      })
    }
  })

  test('rate means wait and resend (keep the text); an old screen is closed with the keep-and-retry code', () => {
    expect(rejectAction('rate')).toBe('wait-and-resend')
    expect(RATE_CLOSE_CODE).toBe(CLOSE_CODES.authzUnavailable)
    expect(closeAction(RATE_CLOSE_CODE)).toBe('keep-and-retry')
    expect(parseRoomMessage(`{"type":"bye","reason":"rate","code":${RATE_CLOSE_CODE}}`)).toEqual({
      type: 'bye',
      reason: 'rate',
      code: RATE_CLOSE_CODE,
    })
  })
})

describe('the questions signal from the room (T2a-10)', () => {
  test('carries no content: anything else in it is dropped', () => {
    expect(parseRoomMessage('{"type":"questions"}')).toEqual({ type: 'questions' })
    expect(parseRoomMessage('{"type":"questions","prompt":"secret","options":["a"]}')).toEqual({ type: 'questions' })
  })
})

describe('the capacity signal from the room (T3a-6, SPEC v06 R14 (5))', () => {
  test('carries only a known level; anything else in it is dropped and unknown levels are ignored', () => {
    expect(parseRoomMessage('{"type":"capacity","level":"near"}')).toEqual({ type: 'capacity', level: 'near' })
    expect(parseRoomMessage('{"type":"capacity","level":"full","structs":1}')).toEqual({
      type: 'capacity',
      level: 'full',
    })
    expect(parseRoomMessage('{"type":"capacity","level":"ok"}')).toEqual({ type: 'capacity', level: 'ok' })
    expect(parseRoomMessage('{"type":"capacity","level":"huge"}')).toBeNull()
    expect(parseRoomMessage('{"type":"capacity"}')).toBeNull()
  })

  test('the level starts at 80 % and is full at the limit', () => {
    expect(capacityLevelOf(0, 100)).toBe('ok')
    expect(capacityLevelOf(79, 100)).toBe('ok')
    expect(capacityLevelOf(80, 100)).toBe('near')
    expect(capacityLevelOf(99, 100)).toBe('near')
    expect(capacityLevelOf(100, 100)).toBe('full')
    expect(capacityLevelOf(101, 100)).toBe('full')
  })

  test('a refusal is a "full" refusal for the struct limit, the size limit and the board element limit only', () => {
    expect(isFullRejection('too-many-parts')).toBe(true)
    expect(isFullRejection('too-large')).toBe(true)
    expect(isFullRejection('content', 'board.too-many-elements')).toBe(true)
    expect(isFullRejection('content', 'board.bad-link')).toBe(false)
    expect(isFullRejection('content')).toBe(false)
    expect(isFullRejection('malformed')).toBe(false)
    expect(isFullRejection('read-only')).toBe(false)
  })
})

describe('the comments signal from the room (T2a-8)', () => {
  test('is read as a bare signal: any extra content is dropped', () => {
    expect(parseRoomMessage('{"type":"comments"}')).toEqual({ type: 'comments' })
    expect(parseRoomMessage('{"type":"comments","body":"secret","threads":[1]}')).toEqual({ type: 'comments' })
  })
})

describe('TC-2: the room generation messages', () => {
  test('4409 means re-base onto the new generation; the generation message and hello generation parse', () => {
    expect(closeAction(CLOSE_CODES.generation)).toBe('rebase')
    expect(parseRoomMessage('{"type":"generation","generation":2}')).toEqual({ type: 'generation', generation: 2 })
    expect(parseRoomMessage('{"type":"generation","generation":2,"client":7,"received":40}')).toEqual({
      type: 'generation',
      generation: 2,
      client: 7,
      received: 40,
    })
    // 片方だけ・形の違う値は、受け取りの時刻として使わない。
    expect(parseRoomMessage('{"type":"generation","generation":2,"client":7}')).toEqual({
      type: 'generation',
      generation: 2,
    })
    expect(parseRoomMessage('{"type":"generation","generation":-1}')).toBeNull()
    expect(parseRoomMessage('{"type":"bye","reason":"generation","code":4409}')).toEqual({
      type: 'bye',
      reason: 'generation',
      code: 4409,
    })
  })
})
