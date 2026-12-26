import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { createRoomRelay } from '../packages/web/src/doc/room-relay'
import { DOC_EDITOR_RULES } from '../packages/shared/src/index'
import { editorText } from './fixtures/doc-api'

// T2a-5: 本物の Worker（本物の部屋・D1・R2。手元の workerd）での確かめ。偽の API は使わない。
// 1. 公開リンクの画面に、新しい形の文書（見出し、リスト、表、リンク）が出る（2つ目のサーバー 8798）。
// 2. 行き先の形の切り替え: 段1の形で作って文字を入れた文書を、切り替えた後に開くと、新しい形（段落）に変わって
//    画面に出る。変える前の版が残る。前の束の画面（版 1 を名乗る）は、もう書けない（3つ目のサーバー 8799。部屋の
//    行き先の形を文書ごとに切り替えられる。e2e/fixtures/convert-worker.mjs）。

import { CONVERT, REAL } from './fixtures/ports'
const OWNER = { email: 'ume@local.invalid', name: 'うめ' }

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function signIn(
  browser: Browser,
  base: string,
): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/status of (403|404)\b/.test(msg.text())) problems.push(msg.text())
  })
  await page.goto(
    `${base}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let json: unknown = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json: json as Record<string, unknown> }
    },
    { method, path, body },
  )
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

test('the public link shows the new form: headings, lists, a table and a safe link', async ({ browser }) => {
  const owner = await signIn(browser, REAL)
  const created = await api(owner.page, 'POST', '/api/artifacts', { kind: 'doc', title: '公開の木' })
  expect(created.status).toBe(201)
  const id = String(created.json.id)
  await owner.page.goto(`${REAL}/d/${id}`)
  await expect(body(owner.page)).toBeEditable()
  // 書式つきの中身を貼る（ページの中で、ブラウザーの貼り付けの出来事を起こす）。
  await body(owner.page).focus()
  await owner.page.evaluate(() => {
    const html =
      '<h1>月の報告</h1><p>本文と<a href="https://example.com/r">外のリンク</a>と<a href="javascript:alert(1)">危ないリンク</a>。</p>' +
      '<ul><li><p>項目一</p></li><li><p>項目二</p></li></ul>' +
      '<table><tr><th><p>列</p></th><th><p>値</p></th></tr><tr><td><p>在庫</p></td><td><p>12</p></td></tr></table>'
    const data = new DataTransfer()
    data.setData('text/html', html)
    data.setData('text/plain', '月の報告')
    document
      .querySelector('.ProseMirror')
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(body(owner.page).locator('h1')).toHaveText('月の報告')
  await expect(body(owner.page).locator('table td')).toHaveCount(2)
  await expect(owner.page.getByText('保存済み')).toBeVisible()

  // 公開リンクを作る（見られる人: リンクを知っている人）。
  await owner.page.getByRole('button', { name: '共有', exact: true }).click()
  const dialog = owner.page.getByRole('dialog', { name: '共有' })
  await expect(dialog.getByText('共有の様子を読み込み中…')).toHaveCount(0)
  await dialog.getByRole('radio', { name: /リンクを知っている人/ }).check()
  await dialog.getByRole('button', { name: 'この設定にする' }).click()
  const url = await dialog.getByRole('textbox', { name: '公開リンクの URL' }).inputValue()
  expect(url).toMatch(/\/s#[A-Za-z0-9_-]{43}$/) // 新しい形（T2b-8）

  const outsider = await browser.newContext({ locale: 'ja-JP' })
  const anon = await outsider.newPage()
  await anon.goto(url)
  const tree = anon.locator('[data-slot="public-body"]')
  await expect(tree.locator('h2')).toHaveText('月の報告')
  await expect(tree.locator('ul li')).toHaveText(['項目一', '項目二'])
  await expect(tree.locator('th')).toHaveText(['列', '値'])
  await expect(tree.locator('td')).toHaveText(['在庫', '12'])
  const link = tree.getByRole('link', { name: '外のリンク' })
  await expect(link).toHaveAttribute('href', 'https://example.com/r')
  await expect(link).toHaveAttribute('rel', /noopener noreferrer/)
  await expect(link).toHaveAttribute('target', '_blank')
  // 危ない URL は、貼り付けの時点で落ちる（文字は残る）。公開リンクにも href は出ない。
  await expect(tree.getByText('危ないリンク')).toBeVisible()
  await expect(tree.locator('a[href^="javascript"]')).toHaveCount(0)
  await expect(tree.locator('script, img')).toHaveCount(0)
  expect(owner.problems).toEqual([])
  await outsider.close()
  await owner.context.close()
})

test('switching the target form: a stage 1 document opens as paragraphs, the version before stays, an old screen cannot write', async ({
  browser,
}) => {
  const owner = await signIn(browser, CONVERT)
  const created = await api(owner.page, 'POST', '/api/artifacts', { kind: 'doc', title: '段1の文書' })
  expect(created.status).toBe(201)
  const id = String(created.json.id)
  // 切り替える前の部屋（段1の形）にする。
  expect((await owner.page.request.post(`${CONVERT}/__fixture/target/${id}?v=1`)).status()).toBe(200)

  // 前の束の画面（版 1 を名乗る）として、素の文字の欄に書く。
  const stage1 = createRoomRelay('doc', { legacy: true })
  stage1.doc.getText('body').insert(0, '一行目\r\n二行目\n\n<b>四行目</b>')
  const update = Array.from(stage1.state)
  const wrote = await owner.page.evaluate(
    async ({ id, update }) => {
      const ticket = await (
        await fetch(`/api/artifacts/${id}/room-ticket`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rulesVersion: 1 }),
        })
      ).json()
      const ws = new WebSocket(`ws://${location.host}/api/artifacts/${id}/room?ticket=${ticket.ticket}`)
      ws.binaryType = 'arraybuffer'
      const varuint = (n: number) => {
        const out: number[] = []
        let v = n
        while (v > 0x7f) {
          out.push((v & 0x7f) | 0x80)
          v = Math.floor(v / 128)
        }
        out.push(v)
        return out
      }
      return await new Promise<{ hello: unknown; echoed: boolean }>((resolve) => {
        let hello: unknown = null
        let sent = false
        ws.onmessage = (e) => {
          if (typeof e.data === 'string') {
            if (e.data.startsWith('__YPS:')) {
              const m = JSON.parse(e.data.slice(6))
              if (m.type === 'hello') hello = m
            }
            if (!sent && hello) {
              sent = true
              ws.send(new Uint8Array([0, 2, ...varuint(update.length), ...update]))
            }
            return
          }
          // 部屋は、当てた更新を送った人にも配り返す（＝保存した）。
          const bytes = new Uint8Array(e.data)
          if (sent && bytes[0] === 0 && bytes[1] === 2) {
            ws.close()
            resolve({ hello, echoed: true })
          }
        }
        setTimeout(() => resolve({ hello, echoed: false }), 5000)
      })
    },
    { id, update },
  )
  expect(wrote.hello).toMatchObject({ rulesVersion: 1, rulesOk: true, canEdit: true })
  expect(wrote.echoed).toBe(true)

  // 行き先をエディターの形にして、部屋を落とす（本体では、T2a-5 の束と一緒に既定が変わり、部屋は配置で起き直す）。
  expect((await owner.page.request.post(`${CONVERT}/__fixture/target/${id}?v=2`)).status()).toBe(200)
  expect((await owner.page.request.post(`${CONVERT}/__fixture/restart/${id}`)).status()).toBe(200)

  // 画面で開くと、部屋が読み込むときに形を変え、段落として出る。打てる。
  await owner.page.goto(`${CONVERT}/d/${id}`)
  await expect(body(owner.page)).toBeEditable({ timeout: 15_000 })
  await expect(body(owner.page).locator(':scope > p')).toHaveText(['一行目', '二行目', '', '<b>四行目</b>'])
  await expect(body(owner.page).locator('b')).toHaveCount(0)
  await body(owner.page).locator(':scope > p').first().click()
  await owner.page.keyboard.press('End')
  await owner.page.keyboard.type('（変えた後に追記）')
  await expect.poll(() => editorText(owner.page)).toBe('一行目（変えた後に追記）\n二行目\n\n<b>四行目</b>')
  await expect(owner.page.getByText('保存済み')).toBeVisible()

  // 変える前の版が残っている。
  const versions = await api(owner.page, 'GET', `/api/artifacts/${id}/versions`)
  expect(versions.status).toBe(200)
  expect((versions.json.items as unknown[]).length).toBeGreaterThanOrEqual(1)

  // 前の束の画面（版 1 を名乗る）は、変えた後の文書を編集できない（「読み直してください」）。
  const old = await owner.page.evaluate(async (id) => {
    const ticket = await (
      await fetch(`/api/artifacts/${id}/room-ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rulesVersion: 1 }),
      })
    ).json()
    const ws = new WebSocket(`ws://${location.host}/api/artifacts/${id}/room?ticket=${ticket.ticket}`)
    return await new Promise<unknown>((resolve) => {
      ws.onmessage = (e) => {
        if (typeof e.data === 'string' && e.data.startsWith('__YPS:')) {
          const m = JSON.parse(e.data.slice(6))
          if (m.type === 'hello') {
            ws.close()
            resolve(m)
          }
        }
      }
      setTimeout(() => resolve(null), 5000)
    })
  }, id)
  expect(old).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: false, canEdit: false })
  expect(owner.problems).toEqual([])
  await owner.context.close()
})
