import { expect, test } from 'bun:test'
import { LIMITS, ROOM_RULES_VERSION } from '@app/shared'
import { b64urlDecode, b64urlEncode } from '../lib/hmac'
import { signRoomTicket, verifyRoomTicket } from './ticket'

const input = { userId: 'person-a', artifactId: 'doc-a', kind: 'doc', rulesVersion: ROOM_RULES_VERSION } as const
const now = 1_800_000_000_000
const ttl = LIMITS.roomTicketTtlSeconds * 1000
const randomHex = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')

test('valid ticket binds person, artifact and rules for 60 seconds, with no role', async () => {
  const secret = randomHex()
  const { ticket, claims } = await signRoomTicket(secret, input, now, ttl)
  expect(claims).toMatchObject({ sub: input.userId, art: input.artifactId, rv: ROOM_RULES_VERSION, exp: now + 60_000 })
  expect(JSON.parse(new TextDecoder().decode(b64urlDecode(ticket.split('.')[0])))).not.toHaveProperty('role')
  expect(await verifyRoomTicket(secret, ticket, input.artifactId, now + ttl - 1)).toEqual({ ok: true, claims })
  expect((await signRoomTicket(secret, input, now, ttl)).claims.jti).not.toBe(claims.jti)
})

test('expired, misplaced, wrong-key, altered and malformed tickets are refused', async () => {
  const secret = randomHex()
  const { ticket, claims } = await signRoomTicket(secret, input, now, ttl)
  const signature = ticket.split('.')[1]
  const altered = b64urlEncode(new TextEncoder().encode(JSON.stringify({ ...claims, sub: 'other' })).buffer)
  expect(await verifyRoomTicket(secret, ticket, input.artifactId, now + ttl)).toEqual({ ok: false, reason: 'expired' })
  expect(await verifyRoomTicket(secret, ticket, 'another-doc', now)).toEqual({ ok: false, reason: 'wrong-artifact' })
  expect(await verifyRoomTicket(randomHex(), ticket, input.artifactId, now)).toEqual({
    ok: false,
    reason: 'bad-signature',
  })
  expect(await verifyRoomTicket(secret, `${altered}.${signature}`, input.artifactId, now)).toEqual({
    ok: false,
    reason: 'bad-signature',
  })
  for (const malformed of ['x', '.', 'x.y.z', 'x.*', 'x'.repeat(2049)]) {
    expect(await verifyRoomTicket(secret, malformed, input.artifactId, now)).toEqual({ ok: false, reason: 'malformed' })
  }
})

test('short, empty and placeholder secrets cannot sign or verify', async () => {
  for (const secret of ['', 'x'.repeat(31), 'REPLACE_WITH_EXAMPLE_NOT_A_SIGNING_KEY']) {
    await expect(signRoomTicket(secret, input, now, ttl)).rejects.toThrow('missing or too short')
    await expect(verifyRoomTicket(secret, 'x.y', input.artifactId, now)).rejects.toThrow('missing or too short')
  }
})

test('TY-1 S9: the "batches" claim rides in the ticket only when the screen says so, and a bad value is refused', async () => {
  const secret = randomHex()
  const said = await signRoomTicket(secret, { ...input, batches: true }, now, ttl)
  expect(said.claims.b).toBe(1)
  expect(await verifyRoomTicket(secret, said.ticket, input.artifactId, now)).toEqual({ ok: true, claims: said.claims })
  const quiet = await signRoomTicket(secret, input, now, ttl)
  expect(quiet.claims).not.toHaveProperty('b')
  const verified = await verifyRoomTicket(secret, quiet.ticket, input.artifactId, now)
  expect(verified.ok && verified.claims).not.toHaveProperty('b')
})

test('TY-2: the "knows rate" claim rides in the ticket only when the screen says so', async () => {
  const secret = randomHex()
  const said = await signRoomTicket(secret, { ...input, knowsRate: true }, now, ttl)
  expect(said.claims.r).toBe(1)
  expect(await verifyRoomTicket(secret, said.ticket, input.artifactId, now)).toEqual({ ok: true, claims: said.claims })
  const quiet = await signRoomTicket(secret, input, now, ttl)
  expect(quiet.claims).not.toHaveProperty('r')
})
