import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { LOGIN_PROVIDERS } from './login-providers'
import type { LoginSlot } from './slots'

/** 差し込み口で入る、クラウド版のログインの値。 */
const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as string

// 差し込み口の決まり（slots.ts の頭）。ほかのテストと同じ実体を使うと、渡したものが残るので、
// テストごとに、別の実体（道の後ろに印を付けて読み直したもの）で確かめる。
let n = 0
const fresh = async (): Promise<typeof import('./slots')> => import(`${join(import.meta.dir, 'slots.ts')}?t=${++n}`)

const fakeLogin = (provider: string): LoginSlot =>
  ({
    provider,
    readConfig: async () => ({ ok: true, config: {} }),
    identify: async () => ({ ok: false, status: 401, reason: 'no_token' }),
    cspExtras: () => ({}),
    publicConfig: () => null,
    apiKeysOverHttp: false,
  }) as unknown as LoginSlot

describe('slots', () => {
  test('TK-7: the signup gate is empty by default (OSS lets everyone in) and must have admit', async () => {
    expect((await fresh()).signupGateSlot()).toBeNull()
    const bad = await fresh()
    expect(() => bad.installSlots({ signup: {} as never })).toThrow(/signup gate/)
    const good = await fresh()
    const gate = { admit: async () => true }
    good.installSlots({ signup: gate })
    expect(good.signupGateSlot()).toBe(gate)
    // TU-6: `sweep` は任意。あるなら関数。
    const odd = await fresh()
    expect(() => odd.installSlots({ signup: { ...gate, sweep: 'hourly' } as never })).toThrow(
      /signup.sweep must be a function/,
    )
  })

  test('TK-1a: the team organization slot is empty by default (nobody may create) and must have mayCreate', async () => {
    expect((await fresh()).teamOrgSlot()).toBeNull()
    const bad = await fresh()
    expect(() => bad.installSlots({ teams: {} as never })).toThrow(/team organization/)
    const good = await fresh()
    const teams = { mayCreate: async () => true }
    good.installSlots({ teams })
    expect(good.teamOrgSlot()).toBe(teams)
  })

  test('TK-6: the terms slot is empty by default (OSS asks nothing) and must have pending and accept', async () => {
    expect((await fresh()).termsSlot()).toBeNull()
    for (const broken of [{}, { pending: async () => [] }, { accept: async () => 'ok' }]) {
      const bad = await fresh()
      expect(() => bad.installSlots({ terms: broken as never })).toThrow(/terms slot/)
    }
    const good = await fresh()
    const terms = { pending: async () => [], accept: async () => 'ok' }
    good.installSlots({ terms })
    expect(good.termsSlot()).toBe(terms)
  })

  test('nothing is installed by default: no value but Access has a login', async () => {
    const slots = await fresh()
    expect(slots.loginSlotFor('access')).toBeNull()
    expect(slots.loginSlotFor(CLOUD)).toBeNull()
    expect(slots.loginSlotFor(undefined)).toBeNull()
  })

  test('an installed login answers only for its own provider value', async () => {
    const slots = await fresh()
    const login = fakeLogin(CLOUD)
    slots.installSlots({ login })
    expect(slots.loginSlotFor(CLOUD)).toBe(login)
    for (const other of ['access', CLOUD.toUpperCase(), ` ${CLOUD}`, '', undefined, null, 1])
      expect(slots.loginSlotFor(other)).toBeNull()
  })

  test('the built-in Access login cannot be replaced, and unknown provider values are refused', async () => {
    for (const provider of ['access', 'google', '', CLOUD.toUpperCase()]) {
      const slots = await fresh()
      expect(() => slots.installSlots({ login: fakeLogin(provider) })).toThrow()
      expect(slots.loginSlotFor(provider)).toBeNull()
    }
  })

  test('slots are installed once, and not after the first read', async () => {
    const twice = await fresh()
    twice.installSlots({ login: fakeLogin(CLOUD) })
    expect(() => twice.installSlots({ login: fakeLogin(CLOUD) })).toThrow()

    const late = await fresh()
    expect(late.loginSlotFor(CLOUD)).toBeNull()
    expect(() => late.installSlots({ login: fakeLogin(CLOUD) })).toThrow()
    expect(late.loginSlotFor(CLOUD)).toBeNull()
  })

  test('the installed slots cannot be swapped afterwards', async () => {
    const slots = await fresh()
    const original = { login: fakeLogin(CLOUD) }
    slots.installSlots(original)
    original.login = fakeLogin(CLOUD)
    expect(slots.loginSlotFor(CLOUD)).not.toBe(original.login)
  })
})
