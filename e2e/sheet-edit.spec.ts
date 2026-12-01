// TS-4: シートの画面（本物の部屋・D1・本物の CSP。2つ目のサーバー 8798。SPEC v07 6.6 の TS-4 の判定）。
//   - 2人が同時に入力して、全員が同じ値。入力から2人の画面まで 100 ms 以内（2万セル）
//   - 選んだだけの状態から、速く打っても、変換を始めても、最初の字が落ちない
//   - 重い式で、画面が固まらず、止められる。計算できないときも、セルの入力と式は見えて、直せる。止まった式を切り分ける
//   - 画面の中の移動でシートを開いても動く。CSP で増えたのは S13 の2項目だけ。公開リンクの画面（/s#…）の CSP の下でも計算が動く
//   - キーボードだけで使える。読むだけの人は直せない
//   - 5万セルで、開く・打つ・スクロールの時間を測る（報告に書く。結果は test-results/sheet-timings.json にも残す）
// 部屋の中身は、sheet_read と同じ HTTP の経路（GET /api/sheets/:id）で読む。ログインと共有は、ボードのテストの道具。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { storageKey } from '../packages/shared/src/product'
import { api, HARUKA, MIO, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ timeout: 180_000 })

type Values = (string | number | boolean | null)[][]

/** sheet_create は1回 1万セルまで。大きいシートは、最初の1枚を1万セルずつに分けて、残りを sheet_edit で書く。 */
const CELLS_PER_REQUEST = 10_000

async function createSheet(page: Page, sheets: { name?: string; values?: Values }[], title = 'シートの試し') {
  const first = sheets[0]?.values ?? []
  const width = Math.max(1, ...first.map((r) => r.length))
  const rowsPerChunk = Math.max(1, Math.floor(CELLS_PER_REQUEST / width))
  const head = first.slice(0, rowsPerChunk)
  const res = await api<{ id: string }>(page, 'POST', '/api/sheets', {
    title,
    sheets: [{ ...sheets[0], ...(sheets[0]?.values ? { values: head } : {}) }, ...sheets.slice(1)],
  })
  expect(res.status, JSON.stringify(res.json).slice(0, 500)).toBe(201)
  const id = res.json.id
  for (let r = rowsPerChunk; r < first.length; r += rowsPerChunk) {
    const read = await api<{ version: number }>(page, 'GET', `/api/sheets/${id}?range=A1`)
    const edit = await api(page, 'POST', `/api/sheets/${id}/edit`, {
      base_version: read.json.version,
      ops: [{ op: 'set_cells', range: `A${r + 1}`, values: first.slice(r, r + rowsPerChunk) }],
    })
    expect(edit.status, JSON.stringify(edit.json).slice(0, 500)).toBe(200)
  }
  return id
}

interface ReadCell {
  cell: string
  value?: string
  /** 計算の Worker が無い配置（この試験のサーバー）では、値のセルは `input` で返る（TS-3 の決め (a)）。 */
  input?: string
  formula?: string
}
async function readCells(page: Page, id: string, range: string) {
  const res = await api<{ cells: ReadCell[] }>(page, 'GET', `/api/sheets/${id}?range=${range}&values=both`)
  expect(res.status).toBe(200)
  return new Map(res.json.cells.map((c) => [c.cell, { ...c, value: c.value ?? c.input }]))
}

const grid = (page: Page) => page.getByTestId('sheet-grid')
const cell = (page: Page, a1: string) => grid(page).locator(`[data-cell="${a1}"]`)
const input = (page: Page) => page.getByTestId('sheet-input')

async function openSheet(side: Side, id: string) {
  await side.page.goto(`${REAL}/t/${id}`)
  await expect(grid(side.page)).toBeVisible({ timeout: 30_000 })
  await expect(side.page.getByTestId('sheet-calc-status')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
}

/** セルを押して選ぶ（焦点は入力に入る）。 */
async function pick(page: Page, a1: string) {
  await cell(page, a1).click()
  await expect(input(page)).toBeFocused()
}

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems, 'no page errors and no CSP violations').toEqual([])
  }
  for (const s of sides) await s.context.close()
}

/** 計算の時間を短くする（保存の値で短くだけできる。index.tsx の calcTimes）。 */
async function shortCalcTimes(side: Side, busyMs: number, abortMs: number) {
  await side.page.evaluate(
    ([kb, ka, b, a]) => {
      localStorage.setItem(kb as string, String(b))
      localStorage.setItem(ka as string, String(a))
    },
    [storageKey('sheet.calcBusyMs'), storageKey('sheet.calcAbortMs'), busyMs, abortMs] as const,
  )
}

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}

/** 測った数を、すぐにファイルへ足す（テストが落ちて Worker が替わっても、それまでの数が残る）。 */
function record(key: string, value: unknown) {
  mkdirSync('test-results', { recursive: true })
  const file = `test-results/sheet-timings-${test.info().project.name}.json`
  let all: Record<string, unknown> = {}
  try {
    all = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    all = {}
  }
  all[key] = value
  writeFileSync(file, JSON.stringify(all, null, 2))
  console.log(`timing ${key}: ${JSON.stringify(value)}`)
}

/** rows × cols の値（数）。 */
function numbers(rows: number, cols: number): Values {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => r * cols + c))
}

test('two people typing at the same time see the same values, and input reaches both screens within 100 ms (20,000 cells)', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const values = numbers(200, 100)
  values[0][0] = 1
  values[0][1] = '=A1*10'
  const id = await createSheet(ume.page, [{ name: 'Data', values }])
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)
  await expect(cell(haruka.page, 'B1')).toHaveText('10')

  // 相手の画面で、セルの字が変わった時刻を記録する（同じ機械の時計。performance.timeOrigin + now）。
  const watch = async (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as { __seen: Record<string, number> }
      w.__seen = {}
      const root = document.querySelector('[data-testid="sheet-grid"]')!
      new MutationObserver((records) => {
        const now = performance.timeOrigin + performance.now()
        for (const r of records) {
          const el = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as HTMLElement | null
          const at = el?.closest('[data-cell]') as HTMLElement | null
          if (at) w.__seen[`${at.dataset.cell}=${at.textContent}`] ??= now
        }
      }).observe(root, { subtree: true, childList: true, characterData: true })
    })
  await watch(ume.page)
  await watch(haruka.page)

  // うめが打つ（A1 を変えると、B1 の式も変わる）。Enter を押した時刻から、2人の画面に出るまで。
  const lat: { self: number; peer: number; formulaPeer: number }[] = []
  for (let i = 0; i < 12; i++) {
    const v = String(100 + i)
    await pick(ume.page, 'A1')
    await ume.page.keyboard.type(v)
    // Enter の時刻を、押す前に付けた見張りで取る（押した後に付けると、間に合わないことがある）。
    await ume.page.evaluate(() => {
      const ta = document.querySelector('[data-testid="sheet-input"]') as HTMLTextAreaElement
      ta.addEventListener(
        'keydown',
        () => {
          ;(window as unknown as { __sent: number }).__sent = performance.timeOrigin + performance.now()
        },
        { once: true, capture: true },
      )
    })
    await ume.page.keyboard.press('Enter')
    const at = await ume.page.evaluate(() => (window as unknown as { __sent: number }).__sent)
    const formula = String(Number(v) * 10)
    await expect(cell(haruka.page, 'A1')).toHaveText(v)
    await expect(cell(haruka.page, 'B1')).toHaveText(formula)
    await expect(cell(ume.page, 'B1')).toHaveText(formula)
    const seenPeer = await haruka.page.evaluate(() => (window as unknown as { __seen: Record<string, number> }).__seen)
    const seenSelf = await ume.page.evaluate(() => (window as unknown as { __seen: Record<string, number> }).__seen)
    lat.push({
      self: seenSelf[`B1=${formula}`] - at,
      peer: seenPeer[`A1=${v}`] - at,
      formulaPeer: seenPeer[`B1=${formula}`] - at,
    })
  }
  const peer = lat.map((l) => l.peer)
  const formulaPeer = lat.map((l) => l.formulaPeer)
  record('20k: Enter → the other screen (value), ms', {
    p50: quantile(peer, 0.5),
    p95: quantile(peer, 0.95),
    all: peer,
  })
  record('20k: Enter → the other screen (dependent formula), ms', {
    p50: quantile(formulaPeer, 0.5),
    p95: quantile(formulaPeer, 0.95),
  })
  record('20k: Enter → own screen (dependent formula), ms', {
    p50: quantile(
      lat.map((l) => l.self),
      0.5,
    ),
  })
  // 成功の条件3（100 ms）: 真ん中の値で見る（重い全体の回で、時々の遅れがありうるため。全部の値は報告に）。
  expect(quantile(formulaPeer, 0.5)).toBeLessThanOrEqual(100)

  // 2人が同時に打つ（違うセル、同じセル）。終わった後、2人の画面と部屋が同じ。
  await pick(ume.page, 'C3')
  await pick(haruka.page, 'D3')
  await Promise.all([
    (async () => {
      for (const v of ['u1', 'u2', 'u3']) {
        await ume.page.keyboard.type(v)
        await ume.page.keyboard.press('Enter')
        await ume.page.keyboard.press('ArrowUp')
      }
    })(),
    (async () => {
      for (const v of ['h1', 'h2', 'h3']) {
        await haruka.page.keyboard.type(v)
        await haruka.page.keyboard.press('Enter')
        await haruka.page.keyboard.press('ArrowUp')
      }
    })(),
  ])
  await Promise.all([pick(ume.page, 'E3'), pick(haruka.page, 'E3')])
  await Promise.all([
    (async () => {
      await ume.page.keyboard.type('=C3&"!"')
      await ume.page.keyboard.press('Enter')
    })(),
    (async () => {
      await haruka.page.keyboard.type('=D3&"?"')
      await haruka.page.keyboard.press('Enter')
    })(),
  ])
  await expect(cell(ume.page, 'C3')).toHaveText('u3')
  await expect(cell(haruka.page, 'D3')).toHaveText('h3')
  // 同じセルへの同時の書き込みは、どちらか一方に、全員が同じにそろう（どちらになるかは決まっていない）。
  await expect
    .poll(async () => {
      const a = await cell(ume.page, 'E3').textContent()
      const b = await cell(haruka.page, 'E3').textContent()
      return a === b && /^(u3!|h3\?)$/.test(a ?? '') ? a : `${a} / ${b}`
    })
    .toMatch(/^(u3!|h3\?)$/)
  const room = await readCells(ume.page, id, 'C3:E3')
  expect(room.get('C3')?.value).toBe('u3')
  expect(room.get('D3')?.value).toBe('h3')
  // 相手の選んでいるセルと名前が見える。
  await expect(ume.page.getByTestId('sheet-peer')).toHaveAttribute('data-peer-cell', 'E4')
  await expect(ume.page.getByTestId('sheet-peer')).toContainText('はるか')
  await done(ume, haruka)
})

test('the first character is never dropped: fast typing and the start of an IME composition from a selected cell', async ({
  browser,
  browserName,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createSheet(ume.page, [{ name: 'S', values: [['x']] }])
  await openSheet(ume, id)
  for (let i = 0; i < 5; i++) {
    const a1 = `B${i + 1}`
    await pick(ume.page, a1)
    await ume.page.keyboard.type(`abc${i}`, { delay: 0 })
    await ume.page.keyboard.press('Enter')
    await expect(cell(ume.page, a1)).toHaveText(`abc${i}`)
  }
  if (browserName === 'chromium') {
    // 変換は Chromium の Input.imeSetComposition（本物の日本語入力ではない。doc-ime.spec.ts と同じやり方）。
    await pick(ume.page, 'C1')
    const cdp = await ume.context.newCDPSession(ume.page)
    for (const r of ['に', 'にほ', 'にほん']) {
      await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
      // 変換中の Enter は確定ではない（格子は何もしない）。
    }
    await expect(ume.page.getByTestId('sheet-formula')).toHaveValue(/に/)
    await cdp.send('Input.insertText', { text: '日本' })
    await ume.page.keyboard.press('Enter')
    await expect(cell(ume.page, 'C1')).toHaveText('日本')
    const room = await readCells(ume.page, id, 'B1:C5')
    expect(room.get('C1')?.value).toBe('日本')
    expect(room.get('B5')?.value).toBe('abc4')
  }
  await done(ume)
})

test('keyboard only: move, type a value and a formula, edit with F2, delete, undo only my own cell, copy and paste with shifted references, jump with the name box, reach the toolbar', async ({
  browser,
  browserName,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await createSheet(ume.page, [
    {
      name: 'S',
      values: [
        [1, 2],
        [3, 4],
      ],
    },
  ])
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)
  const page = ume.page
  // Tab で格子へ（帯の後、式の欄の後）。焦点の名前は「セル A1」。
  await input(page).focus()
  await expect(input(page)).toHaveAccessibleName('セル A1')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(input(page)).toHaveAccessibleName('セル C1')
  await page.keyboard.type('=A1+B1')
  await page.keyboard.press('Enter')
  await expect(cell(page, 'C1')).toHaveText('3')
  await expect(input(page)).toHaveAccessibleName('セル C2')
  // 読み上げ: 移るたびに「場所、値」。
  await page.keyboard.press('ArrowUp')
  await expect(page.getByTestId('sheet-announce')).toHaveText(/^C1、3、式 =A1\+B1/)
  // F2 で直す（今の中身から）。Esc でやめる。
  await page.keyboard.press('F2')
  await page.keyboard.type('*10')
  await page.keyboard.press('Escape')
  await expect(cell(page, 'C1')).toHaveText('3')
  // F2 は今の中身の終わりに足す（=A1+B1*10）。
  await page.keyboard.press('F2')
  await page.keyboard.type('*10')
  await page.keyboard.press('Tab')
  await expect(cell(page, 'C1')).toHaveText('21')
  // コピー（C1）→ C2 へ貼る: 相対の参照がずれる（=A2+B2*10）。外へは値。
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ControlOrMeta+c')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ControlOrMeta+v')
  await expect(cell(page, 'C2')).toHaveText('43')
  await expect(page.getByTestId('sheet-formula')).toHaveValue('=A2+B2*10')
  if (browserName === 'chromium') {
    // 外へ出たのは値（クリップボードの文字）。
    await ume.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('21')
  }
  // はるかが後から B1 を書く。うめの取り消しは、自分の分（C2 の貼り付け、C1 の直し）だけ。
  await haruka.page.getByTestId('sheet-input').focus()
  await pick(haruka.page, 'B1')
  await haruka.page.keyboard.type('5')
  await haruka.page.keyboard.press('Enter')
  await expect(cell(page, 'B1')).toHaveText('5')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(cell(page, 'C2')).toHaveText('')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(cell(page, 'C1')).toHaveText('6')
  await expect(cell(page, 'B1')).toHaveText('5')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(cell(page, 'C1')).toHaveText('51')
  // Delete で消す（範囲）。
  await page.getByTestId('sheet-name-box').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('A1')
  await page.keyboard.press('Enter')
  await expect(input(page)).toBeFocused()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Delete')
  await expect(cell(page, 'A1')).toHaveText('')
  await expect(cell(page, 'A2')).toHaveText('')
  // 名前の欄で遠くへ移る。
  await page.getByTestId('sheet-name-box').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Z90')
  await page.keyboard.press('Enter')
  await expect(input(page)).toHaveAccessibleName('セル Z90')
  await page.keyboard.type('遠い')
  await page.keyboard.press('Enter')
  await expect(cell(page, 'Z90')).toHaveText('遠い')
  // Ctrl+Home で A1。Alt+F10 で帯へ、Esc で格子へ戻る。
  await page.keyboard.press('ControlOrMeta+Home')
  await expect(input(page)).toHaveAccessibleName('セル A1')
  await page.keyboard.press('Alt+F10')
  await expect(
    page.getByRole('toolbar', { name: 'シートの道具' }).getByRole('button', { name: '元に戻す' }),
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(input(page)).toBeFocused()
  // 間違った式は保存しない（理由を出し、直すのを続ける）。
  await page.keyboard.type('=SUM(1,')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('sheet-error')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.type('=RAND()')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('sheet-error')).toContainText('この関数は使えません')
  await page.keyboard.press('Escape')
  const room = await readCells(page, id, 'A1:Z90')
  expect(room.get('C1')?.formula).toBe('=A1+B1*10')
  expect(room.get('A1')).toBeUndefined()
  expect(room.get('Z90')?.value).toBe('遠い')
  await done(ume, haruka)
})

test('a heavy formula does not freeze the screen and can be stopped; inputs and formulas stay visible and editable', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const heavy = `=${Array.from({ length: 3 }, () => 'SUMPRODUCT(SEQUENCE(1000000)*SEQUENCE(1000000))').join('+')}`
  const values: Values = [[1, '=A1+1']]
  for (let i = 0; i < 30; i++) values.push([heavy, `=B${i + 1}+1`])
  const id = await createSheet(ume.page, [{ name: 'Heavy', values }])
  await shortCalcTimes(ume, 300, 25_000)
  await ume.page.goto(`${REAL}/t/${id}`)
  await expect(grid(ume.page)).toBeVisible({ timeout: 30_000 })
  // 計算中を出し、止めるボタンがある。その間も格子は動く（選ぶ、式の欄が変わる）。
  const notice = ume.page.getByTestId('sheet-calc-notice')
  await expect(notice).toHaveAttribute('data-status', 'busy', { timeout: 20_000 })
  await pick(ume.page, 'A2')
  await expect(ume.page.getByTestId('sheet-formula')).toHaveValue(heavy)
  await ume.page.getByTestId('sheet-calc-stop').click()
  await expect(notice).toHaveAttribute('data-status', 'isolating')
  await ume.page.getByTestId('sheet-calc-stop').click()
  await expect(notice).toHaveAttribute('data-status', 'stopped')
  // 式は文字のまま見え、直せる。
  await expect(cell(ume.page, 'A2')).toContainText('=SUMPRODUCT')
  await expect(cell(ume.page, 'A2')).toHaveClass(/sheet-cell-blocked/)
  await pick(ume.page, 'D1')
  await ume.page.keyboard.type('動く')
  await ume.page.keyboard.press('Enter')
  await expect(cell(ume.page, 'D1')).toHaveText('動く')
  // 重い式を全部消して、計算し直す → 計算できる。
  await ume.page.getByTestId('sheet-name-box').focus()
  await ume.page.keyboard.press('ControlOrMeta+a')
  await ume.page.keyboard.type('A2')
  await ume.page.keyboard.press('Enter')
  for (let i = 0; i < 30; i++) {
    await ume.page.keyboard.press('Delete')
    await ume.page.keyboard.press('ArrowDown')
  }
  await ume.page.getByTestId('sheet-calc-restart').click()
  await expect(ume.page.getByTestId('sheet-calc-status')).toHaveAttribute('data-status', 'ready', { timeout: 20_000 })
  await input(ume.page).focus()
  await ume.page.keyboard.press('ControlOrMeta+Home')
  await expect(cell(ume.page, 'B1')).toHaveText('2')
  await expect(cell(ume.page, 'B2')).toHaveText('3')
  await done(ume)
})

test('a formula that cannot be calculated is found, marked for everyone, shown as a formula, and the rest is calculated', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const heavy = `=${Array.from({ length: 6 }, () => 'SUMPRODUCT(SEQUENCE(1000000)*SEQUENCE(1000000))').join('+')}`
  const id = await createSheet(ume.page, [
    {
      name: 'S',
      values: [
        [2, '=A1*3'],
        [heavy, '=B1+1'],
      ],
    },
  ])
  await share(ume.page, id, HARUKA, 'viewer')
  await shortCalcTimes(ume, 100, 250)
  await openSheetLoose(ume, id)
  // 切り分けで A2 だけが外れ、ほかは計算される。編集の人なので、部屋に印が付く。
  const notice = ume.page.getByTestId('sheet-calc-notice')
  await expect(notice).toContainText('計算できない式が 1 個', { timeout: 60_000 })
  await expect(cell(ume.page, 'B2')).toHaveText('7')
  await expect(cell(ume.page, 'A2')).toHaveClass(/sheet-cell-blocked/)
  await expect(ume.page.getByTestId('sheet-calc-unmark')).toBeVisible()
  // 閲覧の人（ふつうの時間）も、印で先に外すので、止まらずに開ける。
  await openSheet(haruka, id)
  await expect(cell(haruka.page, 'B2')).toHaveText('7')
  await expect(cell(haruka.page, 'A2')).toHaveClass(/sheet-cell-blocked/)
  await expect(haruka.page.getByTestId('sheet-calc-notice')).toContainText('計算できない式が 1 個')
  await expect(haruka.page.getByTestId('sheet-calc-unmark')).toHaveCount(0)
  // 直すと（式が替わると）、印は効かなくなり、計算される。
  await pick(ume.page, 'A2')
  await ume.page.keyboard.type('5')
  await ume.page.keyboard.press('Enter')
  await expect(cell(haruka.page, 'A2')).toHaveText('5')
  await expect(haruka.page.getByTestId('sheet-calc-notice')).toHaveCount(0)
  await done(ume, haruka)
})

async function openSheetLoose(side: Side, id: string) {
  await side.page.goto(`${REAL}/t/${id}`)
  await expect(grid(side.page)).toBeVisible({ timeout: 30_000 })
}

test('read-only people can select and copy but not type; there is no toolbar', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const mio = await signIn(browser, MIO)
  const id = await createSheet(ume.page, [{ name: 'S', values: [[1, '=A1+1']] }])
  await share(ume.page, id, MIO, 'viewer')
  await openSheet(mio, id)
  await expect(mio.page.getByTestId('sheet-read-only')).toBeVisible()
  await expect(mio.page.getByTestId('sheet-toolbar')).toHaveCount(0)
  await pick(mio.page, 'B1')
  await expect(mio.page.getByTestId('sheet-formula')).toHaveValue('=A1+1')
  await mio.page.keyboard.type('99')
  await mio.page.keyboard.press('Enter')
  await mio.page.keyboard.press('Delete')
  await expect(cell(mio.page, 'B1')).toHaveText('2')
  // 読むだけの人の Enter は、下へ移るだけ。
  await expect(input(mio.page)).toHaveAccessibleName('セル B2')
  const room = await readCells(ume.page, id, 'A1:B1')
  expect(room.get('B1')?.formula).toBe('=A1+1')
  await done(ume, mio)
})

test('opening a sheet by moving inside the app (from a document and the list) works, and the CSP adds only the two S13 entries', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  await createSheet(ume.page, [{ name: 'S', values: [[4, '=A1*A1']] }], '移動のシート')
  const doc = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title: '移動の文書' })
  expect(doc.status).toBe(201)
  const res = await ume.page.goto(`${REAL}/d/${doc.json.id}`)
  const csp = res?.headers()['content-security-policy'] ?? ''
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(csp).toMatch(/; worker-src 'self'$/)
  expect(csp).not.toContain("'unsafe-eval'")
  expect(csp).not.toMatch(/worker-src[^;]*blob:/)
  // 文書 → 一覧（画面の中の移動）→ シート。読み直さない。
  await ume.page.evaluate(() => {
    ;(window as unknown as { __noReload: boolean }).__noReload = true
  })
  await ume.page
    .getByRole('link', { name: /一覧|戻る/ })
    .first()
    .click()
  await ume.page
    .getByRole('link', { name: /移動のシート/ })
    .first()
    .click()
  await expect(grid(ume.page)).toBeVisible({ timeout: 30_000 })
  await expect(cell(ume.page, 'B1')).toHaveText('16')
  expect(await ume.page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true)
  // 作るメニューからシートを作れる。
  await ume.page.goto(`${REAL}/`)
  await ume.page
    .locator('section[aria-labelledby="new-heading"]')
    .getByRole('button', { name: /^シート/ })
    .click()
  await expect(ume.page).toHaveURL(/\/t\//)
  await expect(grid(ume.page)).toBeVisible({ timeout: 30_000 })
  await pick(ume.page, 'A1')
  await ume.page.keyboard.type('=2^10')
  await ume.page.keyboard.press('Enter')
  await expect(cell(ume.page, 'A1')).toHaveText('1024')
  await done(ume)
})

test('the public link page (/s#…) calculates under its CSP, read-only, and does not leak cell ids', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createSheet(ume.page, [
    { name: 'S', values: [[3, '=A1*7', '=HYPERLINK("https://example.com/x","行き先")']] },
  ])
  const meta = await api<{ metaRev: number }>(ume.page, 'GET', `/api/artifacts/${id}`)
  const link = await api<{ url: string }>(ume.page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta.json.metaRev,
    subject: { type: 'link' },
  })
  expect(link.status).toBe(201)
  const url = link.json.url.replace(/^https?:\/\/[^/]+/, REAL)
  const context = await browser.newContext({ locale: 'ja-JP' })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  const contentBodies: string[] = []
  page.on('response', async (r) => {
    if (new URL(r.url()).pathname === '/s/~/content') contentBodies.push(await r.text())
  })
  const res = await page.goto(url)
  expect(res?.headers()['content-security-policy']).toContain("'wasm-unsafe-eval'")
  await expect(page.getByTestId('public-sheet')).toBeVisible({ timeout: 30_000 })
  await expect(cell(page, 'B1')).toHaveText('21', { timeout: 30_000 })
  // リンクは、開く前に行き先を見せる。
  await expect(cell(page, 'C1').locator('.sheet-link')).toHaveText('行き先')
  await pick(page, 'C1')
  await page.keyboard.press('Alt+Enter')
  await expect(page.getByTestId('slides-leave')).toContainText('example.com')
  await page.keyboard.press('Escape')
  // 読むだけ。
  await pick(page, 'A1')
  await page.keyboard.type('9')
  await page.keyboard.press('Enter')
  await expect(cell(page, 'A1')).toHaveText('3')
  expect(contentBodies.join('')).not.toMatch(/"id"\s*:\s*"s[0-9a-z]{8}\|/)
  expect(contentBodies.join('')).not.toContain('"mark"')
  expect(problems).toEqual([])
  await context.close()
  await done(ume)
})

test('50,000 cells: time to open, to type and see the result, and to scroll (reported)', async ({ browser }) => {
  test.setTimeout(240_000)
  const ume = await signIn(browser, UME)
  // 500 行 × 100 列。左の 50 列（A〜AX）は値、右の 50 列（AY〜CV）は、左隣と上のセルを指す式（AX1 を変えると、右と下の
  // 2万5千の式が全部変わる）。
  const values: Values = []
  for (let r = 0; r < 500; r++) {
    const row: (string | number)[] = []
    for (let c = 0; c < 50; c++) row.push(r * 50 + c)
    for (let c = 50; c < 100; c++) {
      const left = colName(c - 1)
      const up = r === 0 ? '0' : `${colName(c)}${r}`
      row.push(`=${left}${r + 1}+${up}`)
    }
    values.push(row)
  }
  const t0 = Date.now()
  const id = await createSheet(ume.page, [{ name: 'Big', values }], '5万セル')
  record('50k: create via HTTP (sheet_create), ms', Date.now() - t0)
  const page = ume.page
  // 開く: 道を開いてから、右の式の列（計算の結果）が見えるまで。
  const openStart = Date.now()
  await page.goto(`${REAL}/t/${id}`)
  await expect(grid(page)).toBeVisible({ timeout: 60_000 })
  await expect(cell(page, 'A1')).toHaveText('0', { timeout: 60_000 })
  const gridShown = Date.now() - openStart
  await expect(page.getByTestId('sheet-calc-status')).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await expect(cell(page, 'A2')).toHaveText('50')
  const firstValue = Date.now() - openStart
  record('50k: open → grid shown, ms', gridShown)
  record('50k: open → values calculated, ms', firstValue)
  // 打つ: AX1 を変えると、AY1（=AX1+0）から右と下の式が全部変わる。Enter から、隣の AY1 の値が変わるまで（同じ画面）。
  await page.getByTestId('sheet-name-box').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('AX1')
  await page.keyboard.press('Enter')
  await expect(cell(page, 'AY1')).toHaveText('49')
  const typing: number[] = []
  for (let i = 1; i <= 6; i++) {
    const v = String(i * 1000)
    await page.keyboard.type(v)
    await page.evaluate(
      ([want]) => {
        const w = window as unknown as { __t: Promise<{ sent: number; shown: number }> }
        w.__t = new Promise((resolve) => {
          const ta = document.querySelector('[data-testid="sheet-input"]') as HTMLTextAreaElement
          let sent = 0
          ta.addEventListener('keydown', () => (sent = performance.now()), { once: true, capture: true })
          const target = document.querySelector('[data-cell="AY1"]') as HTMLElement
          const mo = new MutationObserver(() => {
            if (target.textContent === want) {
              mo.disconnect()
              resolve({ sent, shown: performance.now() })
            }
          })
          mo.observe(target, { childList: true, characterData: true, subtree: true })
        })
      },
      [v] as const,
    )
    await page.keyboard.press('Enter')
    const t = await page.evaluate(() => (window as unknown as { __t: Promise<{ sent: number; shown: number }> }).__t)
    typing.push(Math.round(t.shown - t.sent))
    await page.keyboard.press('ArrowUp')
  }
  record('50k: Enter → dependent cell shown (25,000 formulas recalculated), ms', {
    p50: quantile(typing, 0.5),
    max: Math.max(...typing),
    all: typing,
  })
  const round = Number(await page.getByTestId('sheet-calc-status').getAttribute('data-roundtrip'))
  record('50k: last calc round trip in the worker (patch), ms', round)
  // スクロール: 一番下まで、少しずつ（ホイール 40 回）。描画の間の時間（フレーム）と、下に着いて値が見えるまで。
  await page.keyboard.press('ControlOrMeta+Home')
  await expect(input(page)).toHaveAccessibleName('セル A1')
  const frames = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const out: number[] = []
        let last = performance.now()
        const end = last + 4000
        const step = (t: number) => {
          out.push(t - last)
          last = t
          if (t < end) requestAnimationFrame(step)
          else resolve(out)
        }
        requestAnimationFrame(step)
      }),
  )
  await grid(page).hover()
  const scrollStart = Date.now()
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 500)
  const gaps = await frames
  const jump = Date.now()
  await page.keyboard.press('ControlOrMeta+End')
  await expect(cell(page, 'CV500')).not.toHaveText('', { timeout: 30_000 })
  record('50k: Ctrl+End → last cell CV500 shown with its value, ms', Date.now() - jump)
  record('50k: scroll (40 wheel steps) frame gaps, ms', {
    p50: Math.round(quantile(gaps, 0.5)),
    p95: Math.round(quantile(gaps, 0.95)),
    max: Math.round(Math.max(...gaps)),
  })
  record('50k: 40 wheel steps + 4 s of frame measuring + Ctrl+End, ms', Date.now() - scrollStart)
  await done(ume)
})

function colName(c: number): string {
  let n = c + 1
  let s = ''
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

test('photos for the report: wide and narrow, light and dark (Chromium only)', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', '写真は1つのブラウザーで撮る')
  const ume = await signIn(browser, UME, { width: 1440, height: 900 })
  const haruka = await signIn(browser, HARUKA)
  const values: Values = [
    ['品目', '数', '単価', '金額', '日付', 'リンク'],
    ['りんご', 12, '¥120', '=B2*C2', '2026/11/26', '=HYPERLINK("https://example.com","資料")'],
    ['みかん', 30, '¥45', '=B3*C3', '2026/11/27', ''],
    ['ぶどう', 4, '¥680', '=B4*C4', '2026/11/28', ''],
    ['合計', '=SUM(B2:B4)', '', '=SUM(D2:D4)', '', ''],
    ['割合', '=B2/B5', '', '', '', ''],
  ]
  const id = await createSheet(
    ume.page,
    [
      { name: '売上', values },
      { name: 'メモ', values: [['下書き']] },
    ],
    '売上の表',
  )
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)
  await pick(haruka.page, 'D5')
  await pick(ume.page, 'D2')
  await expect(ume.page.getByTestId('sheet-peer')).toBeVisible()
  const dir = 'test-results/sheet-photos'
  mkdirSync(dir, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await ume.page.evaluate(
      (s) => document.documentElement.setAttribute('data-theme', s === 'dark' ? 'u-c-dark' : 'u-c'),
      scheme,
    )
    await ume.page.setViewportSize({ width: 1440, height: 900 })
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${dir}/wide-${scheme}.png` })
    await ume.page.setViewportSize({ width: 390, height: 844 })
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${dir}/narrow-${scheme}.png` })
  }
  await done(ume, haruka)
})
