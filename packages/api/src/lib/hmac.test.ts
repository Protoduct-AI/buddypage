import { describe, expect, test } from 'bun:test'
import { b64urlDecode, b64urlEncode, hmacSign, hmacVerify } from './hmac'

// T1-1 で足したテスト。Glance では、この部品は券のテスト（中身の Worker 側）を通して確かめていた。
describe('hmac', () => {
  test('base64url round-trips bytes without padding or URL-unsafe characters', () => {
    const bytes = new Uint8Array([0, 250, 251, 252, 253, 254, 255, 1, 2])
    const encoded = b64urlEncode(bytes.buffer as ArrayBuffer)
    expect(encoded).not.toMatch(/[+/=]/)
    expect(Array.from(b64urlDecode(encoded))).toEqual(Array.from(bytes))
  })

  test('a signature verifies for the same secret and message', async () => {
    const mac = await hmacSign('secret-a', 'message')
    expect(await hmacVerify('secret-a', 'message', mac)).toBe(true)
  })

  test('a different secret, a different message, or a tampered MAC fails', async () => {
    const mac = await hmacSign('secret-a', 'message')
    expect(await hmacVerify('secret-b', 'message', mac)).toBe(false)
    expect(await hmacVerify('secret-a', 'message2', mac)).toBe(false)
    const flipped = (mac[0] === 'A' ? 'B' : 'A') + mac.slice(1)
    expect(await hmacVerify('secret-a', 'message', flipped)).toBe(false)
  })

  test('a MAC that is not base64url fails instead of throwing', async () => {
    expect(await hmacVerify('secret-a', 'message', '!!not base64!!')).toBe(false)
    expect(await hmacVerify('secret-a', 'message', '')).toBe(false)
  })

  test('the signature matches RFC 4231 case 2', async () => {
    const mac = await hmacSign('Jefe', 'what do ya want for nothing?')
    const hex = Array.from(b64urlDecode(mac), (b) => b.toString(16).padStart(2, '0')).join('')
    expect(hex).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  })
})
