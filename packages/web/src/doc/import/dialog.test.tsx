// 取り込みの窓（T2b-11）: 一覧の「新しく作る」から開き、ファイルを選ぶと文書ができる。落としたものは一覧で見せる。
import { beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { fakeServer, press, renderShell, unnamedButtons } from '@/shell/list/testing'
import { fileOf, hyperlink, linkRel, makeDocx, para, PNG } from './testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

/** 一覧の手元の API に、文書を作る・画像・本文の道を足す。 */
function server(options: { edit?: number } = {}) {
  const base = fakeServer()
  const list = base.fetcher
  const sent: string[] = []
  base.fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method === 'POST' && url === '/api/docs') {
      sent.push('create')
      return Response.json({ id: 'imp-1', version: 1, blocks: ['b1'] }, { status: 201 })
    }
    if (method === 'POST' && url.startsWith('/api/artifacts/imp-1/attachments')) {
      sent.push('image')
      return Response.json({ id: 'e'.repeat(32) }, { status: 201 })
    }
    if (method === 'POST' && url === '/api/docs/imp-1/edit') {
      sent.push('edit')
      const status = options.edit ?? 200
      return Response.json(status === 200 ? { version: 2 } : { error: 'x' }, { status })
    }
    if (method === 'DELETE' && url === '/api/artifacts/imp-1') {
      sent.push('trash')
      return Response.json({ id: 'imp-1' })
    }
    return list(input, init)
  }) as typeof base.fetcher
  return { base, sent }
}

async function openDialog() {
  await press(() => fireEvent.click(screen.getByRole('button', { name: /^取り込む/ })))
  return screen.findByRole('dialog', { name: 'ファイルから取り込む' })
}

async function choose(dialog: HTMLElement, file: File) {
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement
  await act(async () => {
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    fireEvent.change(input)
  })
}

describe('取り込みの窓', () => {
  test('見出しの横のボタンと「新しく作る」のメニューから開ける。名前の無いボタンが無い。閉じると焦点が戻る', async () => {
    const { base } = server()
    await renderShell(base)
    await screen.findByText('まだ何もありません')
    const opener = screen.getByRole('button', { name: /^取り込む/ })
    expect(opener.getAttribute('aria-haspopup')).toBe('dialog')
    expect(opener.textContent).toContain('Markdown・Word から')
    const dialog = await openDialog()
    expect(within(dialog).getByRole('button', { name: 'ファイルを選ぶ' })).toBeTruthy()
    expect((dialog.querySelector('input[type="file"]') as HTMLInputElement).accept).toContain('.docx')
    expect(unnamedButtons(dialog)).toEqual([])
    await press(() => fireEvent.keyDown(dialog, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const trigger = screen.getByRole('button', { name: '新しく作る' })
    await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'ファイルから取り込む…' })))
    const again = await screen.findByRole('dialog', { name: 'ファイルから取り込む' })
    // メニューの項目は消えるので、閉じた後の焦点は、見出しの横の「取り込む」へ戻る（body に落とさない）。
    await press(() => fireEvent.keyDown(again, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement?.id).toBe('import-open'))
  })

  test('落としたものが無ければ、すぐ文書が開く', async () => {
    const { base, sent } = server()
    const { router } = await renderShell(base)
    await screen.findByText('まだ何もありません')
    const dialog = await openDialog()
    await choose(dialog, fileOf('a.md', '# 題\n\n本文'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/imp-1'))
    expect(sent).toEqual(['create', 'edit'])
  })

  test('落としたものがあれば、窓の中に一覧を出し、結果の見出しに焦点を移す', async () => {
    const { base } = server()
    const { router } = await renderShell(base)
    await screen.findByText('まだ何もありません')
    const dialog = await openDialog()
    const docx = makeDocx({
      body: para('本文') + hyperlink('rL', '悪い'),
      rels: linkRel('rL', 'javascript:alert(1)'),
      files: { 'word/media/x.png': PNG },
    })
    await choose(dialog, fileOf('報告.docx', docx))
    const heading = await within(dialog).findByRole('heading', { name: '「報告」を作りました' })
    // 要素どうしを toBe で比べない: 待つ間に外れると、Bun が2つの要素（画面全体につながる）を文字にして、
    // 1回で数十 MB・数十秒かかり、上限の時間を越えていた（TF-8）。真偽で比べる（ほかのテストと同じ形）。
    await waitFor(() => expect(document.activeElement === heading).toBe(true))
    const list = within(dialog).getByRole('list', { name: '次のものは、そのままでは入れませんでした:' })
    expect(list.textContent).toContain('危ないリンク 1 個のリンクを外しました')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '文書を開く' })))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/imp-1'))
  })

  test('取り込めないファイルは、理由を出して窓はそのまま（何も作らない）', async () => {
    const { base, sent } = server()
    await renderShell(base)
    await screen.findByText('まだ何もありません')
    const dialog = await openDialog()
    await choose(dialog, fileOf('a.docx', 'これは zip ではない'))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe('ファイルを読めませんでした。壊れているか、形が違います。')
    await choose(dialog, fileOf('a.pdf', '%PDF-1.7'))
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain('このファイルの形は取り込めません'),
    )
    expect(sent).toEqual([])
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('本文を書けなかったら、作った文書をごみ箱へ入れて、理由を出す', async () => {
    const { base, sent } = server({ edit: 500 })
    await renderShell(base)
    await screen.findByText('まだ何もありません')
    const dialog = await openDialog()
    await choose(dialog, fileOf('a.md', '本文'))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe('取り込めませんでした。もう一度お試しください。')
    expect(sent).toEqual(['create', 'edit', 'trash'])
  })
})

describe('選んだ時にだけ読み込む', () => {
  test('mammoth・fflate と読む部品は、取り込みの束（run.ts から先）だけ。入口は動的な import だけ', () => {
    const dir = import.meta.dir
    const entry = readFileSync(join(dir, 'index.tsx'), 'utf8')
    expect(entry).not.toMatch(/from '\.\/(run|read|zip|clean)'/)
    expect(entry).toContain("import('./run')")
    // 入口が静かに読み込むのは、軽い model.ts だけ。
    const model = readFileSync(join(dir, 'model.ts'), 'utf8')
    expect(model).not.toMatch(/^import /m)
    const offenders: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const path = join(d, e.name)
        if (e.isDirectory()) walk(path)
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          if (/from ['"](mammoth|@app\/editor\/import)['"]/.test(readFileSync(path, 'utf8')))
            offenders.push(path.slice(join(dir, '..', '..').length + 1))
        }
      }
    }
    walk(join(dir, '..', '..'))
    expect(offenders).toEqual(['doc/import/read.ts'])
  })
})
