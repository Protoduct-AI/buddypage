// Local fixtures. Private keys exist only in the process running the tests.
import { generateKeyPairSync, sign } from 'node:crypto'

export const APP_ORIGIN = 'https://app.example.test'
export const ACCESS_HOST = 'fixture.cloudflareaccess.com'
export const ACCESS_ISSUER = `https://${ACCESS_HOST}`
export const ACCESS_AUD = 'a'.repeat(64)
export const OWNER_EMAIL = 'owner@example.test'
export const KID = 'test-key'

export function makeSigningKey(kid = KID, modulusLength = 2048) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength })
  return {
    pem: publicKey.export({ type: 'spki', format: 'pem' }),
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' },
    sign(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
      const json64 = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
      const content = `${json64({ typ: 'JWT', alg: 'RS256', kid, ...header })}.${json64(claims)}`
      return `${content}.${sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url')}`
    },
  }
}

export type SigningKey = ReturnType<typeof makeSigningKey>
export const nowSecs = () => Math.floor(Date.now() / 1000)

export function accessClaims(overrides: Record<string, unknown> = {}) {
  const now = nowSecs()
  return {
    iss: ACCESS_ISSUER,
    aud: [ACCESS_AUD],
    sub: 'access-person',
    email: OWNER_EMAIL,
    exp: now + 300,
    nbf: now - 10,
    ...overrides,
  }
}

export const accessEnv = {
  PUBLIC_ORIGIN: APP_ORIGIN,
  LOGIN_PROVIDER: 'access',
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD,
  BOOTSTRAP_OWNER_EMAIL: OWNER_EMAIL,
} as const
