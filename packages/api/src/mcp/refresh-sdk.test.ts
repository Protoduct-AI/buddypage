// 公式の MCP の client SDK で、券の期限切れの後に道具を並べて呼ぶ場面（SPEC v03 7.3 の見直しのテスト⑤）。
// SDK は、期限切れの後の並んだ呼び出しで、同じ更新券を2回送る（T1-8a2 の報告の S2）。直前の世代の券が猶予の
// 内に来たら許可を止めずに「待って」（503）と答えるので、2つめの呼び出しだけが失敗し、許可は生きたまま、
// 保存した新しい券で次の呼び出しが通る（SDK は temporarily_unavailable では券を捨てない）。
import { afterEach, expect, mock, setSystemTime, test } from 'bun:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { ACCESS_TOKEN_TTL_SECONDS } from '../oauth/constants'
import { makeExecutionContext } from '../test/api-key-kit'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'

afterEach(() => setSystemTime())

/**
 * 下の2つの「待つ所」の上限（直しの一覧の 62）。答えの正しさは時間に頼らない（ふつうは数ミリ秒で済む）。
 * SDK が変わって待つものが来なくなったときに、テストの時間切れ（理由が出ない）ではなく、理由つきで落とすため。
 * 守りは弱めない: 上限に当たったら、テストは必ず落ちる。
 */
const WAIT_LIMIT_MS = 10_000

/** `promise` を待つ。上限までに来なければ、`why` を理由にして落とす。 */
async function waitOrFail(promise: Promise<unknown>, why: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(why)), WAIT_LIMIT_MS)
  })
  try {
    await Promise.race([promise, limit])
  } finally {
    clearTimeout(timer)
  }
}

const NO_STREAM =
  'refresh-sdk (fix 62): the client SDK did not open GET /mcp after connecting. This test waits for it so that it ' +
  'cannot slip past the token expiry and refresh first. If the SDK no longer opens that stream, remove this wait.'
const ONE_REFRESH =
  'refresh-sdk (fix 62): the client SDK sent only one refresh for two calls made at once after the expiry. This test ' +
  'checks the same old refresh token arriving twice (SPEC 7.3 (5)); if the SDK now shares one refresh between calls, ' +
  'that case no longer happens from the SDK and the test must be rewritten (do not just loosen it).'

test('7.3 (5) the official client SDK: two calls at once after the access token expired keep the grant, and the next call works', async () => {
  const w = await makeMcpWorld(mock.module)
  await w.person('u-1')
  const c = await w.connect({ userId: 'u-1' })
  let saved: Record<string, unknown> = {
    access_token: c.access_token,
    refresh_token: c.refresh_token,
    token_type: 'Bearer',
  }
  const log: string[] = []
  const redirectUrl = 'http://127.0.0.1:7777/callback'
  const provider = {
    get redirectUrl() {
      return redirectUrl
    },
    get clientMetadata() {
      return { client_name: 'sdk check', redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none' }
    },
    clientInformation: () => ({ client_id: c.clientId }),
    tokens: () => saved,
    saveTokens: (tokens: Record<string, unknown>) => {
      log.push('saveTokens')
      saved = { ...saved, ...tokens }
    },
    redirectToAuthorization: () => {
      log.push('redirectToAuthorization')
    },
    saveCodeVerifier: () => {},
    codeVerifier: () => c.verifier,
    invalidateCredentials: (scope: string) => {
      log.push(`invalidateCredentials:${scope}`)
    },
  }
  // SDK の通信を、手元の Worker（本物の OAuth の層と /mcp）に向ける。bun の Request は Host を付けないので付ける。
  // 券の入口（/oauth/token）だけは1つずつ流す: 本物の環境で観察した順（1つめの更新が終わってから、同じ古い券の
  // 2つめが届く）を作り、「使用中」（refresh_busy）ではなく、直前の世代の猶予（refresh_grace）を通すため。
  // **1つめの更新は、2つめの更新の要求が届くまで流さない**（直しの一覧の 48）。流してしまうと、機械が重いときに
  // 2つめの呼び出しが、1つめが保存した新しい券を読んでから更新し、[200, 200] になって落ちていた（時間切れではない。
  // 2つめの呼び出しを1つめの更新の後まで遅らせると、毎回そうなることを確かめた）。どちらの順でも製品の動きは
  // 正しいが、このテストが見たいのは「同じ古い券が2回届く」場面なので、その順を毎回作る。
  //
  // もう1つ（同じ直しで見つけた）: SDK は接続の後に、裏で GET /mcp（知らせの流れ）を1回開く（ここでは 405 で
  // 断られて終わる）。機械が重いと、それが期限切れの後にずれ込み、同じ古い券で3つめの更新を送って先に 200 を
  // 取り、並べた2つの呼び出しが両方とも 503 で失敗していた。だから、期限切れにする前に、その GET の答えを待つ。
  let streamAnswered: () => void = () => {}
  const streamTried = new Promise<void>((resolve) => {
    streamAnswered = resolve
  })
  let tokenLane: Promise<unknown> = Promise.resolve()
  const tokenStatuses: number[] = []
  let tokenRequests = 0
  let secondArrived: () => void = () => {}
  const bothSent = new Promise<void>((resolve) => {
    secondArrived = resolve
  })
  /** 2つめの更新を待ちきれなかった理由（あれば、並べた呼び出しの後で、この理由で落とす）。 */
  const stalled: { error: Error | null } = { error: null }
  /** 1つめの更新が届いた時から、2つめを待つ（上限はそこから数える）。 */
  const waitForSecond = () =>
    waitOrFail(bothSent, ONE_REFRESH).catch((error: Error) => {
      stalled.error = error
      throw error
    })
  const send = (request: Request) => {
    const headers = new Headers(request.headers)
    headers.set('Host', new URL(ORIGIN).host)
    return w.worker.fetch(
      new Request(request, { headers }) as never,
      w.env,
      makeExecutionContext().ctx,
    ) as Promise<Response>
  }
  const fetchToWorker = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (new URL(request.url).pathname !== '/oauth/token') {
      const res = await send(request)
      if (request.method === 'GET' && new URL(request.url).pathname === '/mcp') streamAnswered()
      return res
    }
    tokenRequests++
    if (tokenRequests === 2) secondArrived()
    const before = tokenLane
    const turn = (tokenRequests === 1 ? Promise.all([before, waitForSecond()]) : before).then(() => send(request))
    tokenLane = turn.catch(() => undefined)
    const res = await turn
    tokenStatuses.push(res.status)
    return res
  }
  const client = new Client({ name: 'sdk-check', version: '0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      authProvider: provider as never,
      fetch: fetchToWorker as typeof fetch,
    }),
  )
  const call = async () => {
    try {
      await client.callTool({ name: 'whoami', arguments: {} })
      return 'ok'
    } catch {
      return 'failed'
    }
  }
  expect(await call()).toBe('ok')
  // 裏の GET /mcp が、期限切れの前に済んでいること（上の注）。来なければ、理由つきで落とす。
  await waitOrFail(streamTried, NO_STREAM)

  // 券の期限切れ → 2つを並べて呼ぶ。
  const t0 = Date.now()
  setSystemTime(new Date(t0 + (ACCESS_TOKEN_TTL_SECONDS + 60) * 1000))
  const both = await Promise.all([call(), call()])
  if (stalled.error) throw stalled.error
  expect(both).toContain('ok')
  // 更新は2回送られ、1つめが新しい券を得て、2つめ（同じ古い券）は猶予で「待って」になった。
  expect(tokenStatuses).toEqual([200, 503])
  expect(w.ledgerRows().revoked).toBe(0)
  // SDK は、保存した券を捨てず、同意し直しにも進んでいない。
  expect(log).not.toContain('redirectToAuthorization')
  expect(log.filter((entry) => entry.startsWith('invalidateCredentials'))).toEqual([])
  // 次の呼び出しは、保存した新しい券で通る。
  expect(await call()).toBe('ok')
  expect(w.ledgerRows().revoked).toBe(0)
  await client.close()
}, 30_000)
