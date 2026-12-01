// 直し J の戻りを、本物の Chromium で見張る（T1-2b で本物の環境で見つけた不具合）。
// Chrome は、フォームを送った後の**転送の先**にも CSP の `form-action` を当てる。同意の画面の「許可する」は、
// 自分の道へ POST した後、クライアントの戻り先（ここでは 127.0.0.1 の受け口）へ 302 で転送する。
// `form-action 'self'` だけだと、ブラウザーが転送を止め、コードがクライアントに届かない。手元の単体の試験は
// ヘッダーの文字しか見ないので、ここで「ブラウザーが本当に受け口まで行く」ことを見る。
// 配置は T1-11 の作り物の Access のログイン（playwright.config.ts の2つ目のサーバー）。
import { createHash, randomBytes } from 'node:crypto'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'

import { REAL } from './fixtures/ports'
const OWNER = { email: 'ume@local.invalid', name: 'うめ' }

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** 1回だけ受ける、クライアントの戻り先の受け口。届いた問いを返す。 */
function receiver(): Promise<{ server: Server; port: number; arrived: Promise<URLSearchParams> }> {
  return new Promise((resolve) => {
    let deliver: (q: URLSearchParams) => void = () => {}
    const arrived = new Promise<URLSearchParams>((r) => {
      deliver = r
    })
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
      if (url.pathname === '/callback') deliver(url.searchParams)
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port, arrived }))
  })
}

test('fix J: in Chromium, approving on the consent page reaches the client’s loopback redirect, and the code exchanges', async ({
  browser,
  request,
}) => {
  const { server, port, arrived } = await receiver()
  try {
    const redirectUri = `http://127.0.0.1:${port}/callback`
    const reg = await request.post(`${REAL}/oauth/register`, {
      data: {
        client_name: 'e2e consent redirect',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
    })
    expect(reg.status()).toBe(201)
    const { client_id } = (await reg.json()) as { client_id: string }

    const verifier = b64url(randomBytes(48))
    const challenge = b64url(createHash('sha256').update(verifier).digest())
    const authorize = `${REAL}/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: redirectUri,
      scope: 'artifacts:read',
      state: 'e2e-state',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: `${REAL}/mcp`,
    })}`

    const context = await browser.newContext({ locale: 'ja-JP' })
    const page = await context.newPage()
    const cspErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /Content Security Policy/.test(msg.text())) cspErrors.push(msg.text())
    })
    await page.goto(
      `${REAL}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=${encodeURIComponent(authorize.slice(REAL.length))}`,
    )
    await expect(page.getByRole('button', { name: '許可する' })).toBeVisible()
    await page.getByRole('button', { name: '許可する' }).click()

    const query = await arrived
    expect(query.get('state')).toBe('e2e-state')
    const code = query.get('code') ?? ''
    expect(code).not.toBe('')
    await expect(page).toHaveURL(new RegExp(`^http://127\\.0\\.0\\.1:${port}/callback\\?`))
    expect(cspErrors).toEqual([])

    const token = await request.post(`${REAL}/oauth/token`, {
      form: { grant_type: 'authorization_code', client_id, code, redirect_uri: redirectUri, code_verifier: verifier },
    })
    expect(token.status()).toBe(200)
    await context.close()
  } finally {
    server.close()
  }
})
