// 取り込みの流れ（T2b-11）: 作る → 画像を上げる → 本文を書く。送り先は同じオリジンの API だけ。失敗したら片づける。
import { describe, expect, test } from 'bun:test'
import { IMPORT_MAX_BYTES, IMPORT_MAX_CHARS, ImportError, type ImportStage } from './model'
import { runImport, swapImages } from './run'
import { fileOf, PNG, PNG_DATA_URL } from './testing'

interface Call {
  method: string
  url: string
  body: unknown
  headers: Record<string, string>
}

const ATT = 'f'.repeat(32)

function fakeServer(options: { create?: number; upload?: number[]; edit?: number; blocks?: string[] } = {}): {
  fetcher: typeof fetch
  calls: Call[]
} {
  const calls: Call[] = []
  const uploads = [...(options.upload ?? [])]
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    let body: unknown = init?.body
    if (typeof body === 'string') body = JSON.parse(body)
    calls.push({ method, url, body, headers })
    if (method === 'POST' && url === '/api/docs') {
      const status = options.create ?? 201
      if (status !== 201) return Response.json({ error: 'x' }, { status })
      return Response.json({ id: 'doc-1', version: 3, blocks: options.blocks ?? ['blk1'] }, { status: 201 })
    }
    if (method === 'POST' && url.startsWith('/api/artifacts/doc-1/attachments')) {
      const status = uploads.shift() ?? 201
      if (status >= 300) return Response.json({ error: 'x' }, { status })
      return Response.json({ id: ATT, mediaType: 'image/png', sizeBytes: 1 }, { status })
    }
    if (method === 'POST' && url === '/api/docs/doc-1/edit') {
      const status = options.edit ?? 200
      return Response.json(status === 200 ? { version: 4, markdown_losses: [] } : { error: 'x' }, { status })
    }
    if (method === 'DELETE' && url === '/api/artifacts/doc-1') return Response.json({ id: 'doc-1' })
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetcher, calls }
}

const problem = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (err) {
    return err instanceof ImportError ? err.problem : `other: ${String(err)}`
  }
  return 'none'
}

describe('runImport', () => {
  test('作る（題・フォルダ）→ 画像を上げる → 最初の段落を本文に差し替える。冪等キーを付ける', async () => {
    const { fetcher, calls } = fakeServer()
    const stages: ImportStage['stage'][] = []
    const file = fileOf('note.md', `# 会の記録\n\n本文 [x](javascript:alert(1))\n\n![図](${PNG_DATA_URL})\n`)
    const result = await runImport({ file, folderId: 'fold-1', fetcher, onStage: (s) => stages.push(s.stage) })
    expect(result).toEqual({ id: 'doc-1', title: '会の記録', dropped: [{ kind: 'unsafeLink', count: 1 }] })
    expect(calls.map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual([
      'POST /api/docs',
      'POST /api/artifacts/doc-1/attachments',
      'POST /api/docs/doc-1/edit',
    ])
    expect(calls[0]!.body).toEqual({ title: '会の記録', folderId: 'fold-1' })
    expect(calls[0]!.headers['idempotency-key']).toBeTruthy()
    expect(calls[1]!.headers['content-type']).toBe('image/png')
    expect(calls[1]!.body).toEqual(PNG)
    const edit = calls[2]!.body as { base_version: number; ops: { op: string; id: string; markdown: string }[] }
    expect(edit.base_version).toBe(3)
    expect(edit.ops[0]!.op).toBe('replace_block')
    expect(edit.ops[0]!.id).toBe('blk1')
    expect(edit.ops[0]!.markdown).toContain(`![図](attachment:${ATT})`)
    expect(edit.ops[0]!.markdown).not.toContain('javascript:')
    expect(calls[2]!.headers['idempotency-key']).toBeTruthy()
    // 外へは送らない（全部、同じオリジンの道）。
    for (const c of calls) expect(c.url.startsWith('/api/')).toBe(true)
    expect(stages).toEqual(['reading', 'creating', 'images', 'images', 'writing'])
  })

  test('本文が空なら、作るだけ（書かない）', async () => {
    const { fetcher, calls } = fakeServer()
    await runImport({ file: fileOf('空.md', '# 題だけ\n'), fetcher })
    expect(calls.map((c) => c.method + c.url)).toEqual(['POST/api/docs'])
  })

  test('読めない Markdown（引用 2 万段）は、空の文書を作らずに断る', async () => {
    const { fetcher, calls } = fakeServer()
    const file = fileOf('a.md', `# 題\n\n本文\n\n${'>'.repeat(20_000)} x\n`)
    expect(await problem(runImport({ file, fetcher }))).toBe('broken')
    expect(calls).toEqual([])
  })

  test('大きすぎるファイル・長すぎる本文は、何も作らずに断る', async () => {
    const { fetcher, calls } = fakeServer()
    const big = new File([new Uint8Array(IMPORT_MAX_BYTES + 1)], 'a.md')
    expect(await problem(runImport({ file: big, fetcher }))).toBe('tooLarge')
    const long = fileOf('a.md', `${'あ'.repeat(IMPORT_MAX_CHARS)}\n\nい`)
    expect(await problem(runImport({ file: long, fetcher }))).toBe('tooLong')
    expect(calls).toEqual([])
  })

  test('作れない: 権限は forbidden、回数の制限は rateLimited', async () => {
    expect(await problem(runImport({ file: fileOf('a.md', 'x'), fetcher: fakeServer({ create: 403 }).fetcher }))).toBe(
      'forbidden',
    )
    expect(await problem(runImport({ file: fileOf('a.md', 'x'), fetcher: fakeServer({ create: 429 }).fetcher }))).toBe(
      'rateLimited',
    )
  })

  test('本文を書けなかったら、作った文書をごみ箱へ入れる', async () => {
    const { fetcher, calls } = fakeServer({ edit: 422 })
    expect(await problem(runImport({ file: fileOf('a.md', '本文'), fetcher }))).toBe('failed')
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/artifacts/doc-1' })
  })

  test('画像が回数の制限に当たったら、残りは上げずに数える（本文は書く）', async () => {
    const png2 = new Uint8Array([...PNG, 1])
    const png3 = new Uint8Array([...PNG, 2])
    const md = [PNG, png2, png3]
      .map((b, i) => `![${i}](data:image/png;base64,${btoa(String.fromCharCode(...b))})`)
      .join('\n\n')
    const { fetcher, calls } = fakeServer({ upload: [201, 429] })
    const result = await runImport({ file: fileOf('a.md', `${md}\n\n本文`), fetcher })
    expect(result.dropped).toEqual([{ kind: 'imageFailed', count: 2 }])
    expect(calls.filter((c) => c.url.includes('/attachments')).length).toBe(2)
    const edit = calls.at(-1)!.body as { ops: { markdown: string }[] }
    expect(edit.ops[0]!.markdown.match(/attachment:/g)?.length).toBe(1)
  })

  test('swapImages: 上げられなかった画像は落とす', () => {
    const nodes = [
      { type: 'image', attrs: { attachment: 'p1', alt: 'a' } },
      { type: 'image', attrs: { attachment: 'p2', alt: 'b' } },
    ]
    expect(swapImages(nodes, new Map([['p1', ATT]]))).toEqual([{ type: 'image', attrs: { attachment: ATT, alt: 'a' } }])
  })
})
