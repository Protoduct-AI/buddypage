// 取り込みの本体（T2b-11）。index.tsx が、押したときにだけ読み込む（`mammoth` と、Word を読む部品は、この束の中だけ）。
//
// 1. ファイルを読む（read.ts。通信しない）。本文が長すぎれば、何も作らずに断る。
// 2. 新しい文書を作る（POST /api/docs。題だけ）。
// 3. 画像を、その文書の添付に上げる（1つずつ。回数の制限に当たったら、残りは上げない）。
// 4. 本文を書く（POST /api/docs/:id/edit。最初の空の段落を差し替える）。部屋とサーバーが、もう一度、決まりで確かめる。
// 書けなかったら、作った文書をごみ箱へ入れる（空の文書を残さない）。
// 送り先は、同じオリジンの API だけ（外へは通信しない）。
import { serializeMarkdown, type DocNode } from '@app/editor'
import { refill, sniffImage } from './clean'
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CHARS,
  ImportError,
  type ImportResult,
  type ImportStage,
  type Tally,
} from './model'
import { memoGuard } from '@/lib/memo'
import { readImportFile } from './read'

export interface RunImport {
  file: File
  folderId?: string | null
  /** 置く組織（TK-1b。今の組織。画面は必ず送る）。 */
  orgId?: string | null
  onStage?(stage: ImportStage): void
  fetcher?: typeof fetch
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

const problemOfStatus = (status: number) =>
  status === 403 || status === 401 ? 'forbidden' : status === 429 ? 'rateLimited' : 'failed'

async function send(fetcher: typeof fetch, path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(path, { credentials: 'include', ...init })
  } catch {
    throw new ImportError('failed')
  }
}

const jsonPost = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
  body: JSON.stringify(body),
})

/** 画像の仮の ID を、上げた添付の ID に差し替える。上げられなかったものは落とす。 */
export function swapImages(nodes: readonly DocNode[], ids: ReadonlyMap<string, string>): DocNode[] {
  return nodes.flatMap((n): DocNode[] => {
    if (n.type === 'image') {
      const id = ids.get(String(n.attrs?.attachment ?? ''))
      return id ? [{ ...n, attrs: { ...n.attrs, attachment: id } }] : []
    }
    if (!n.content) return [n]
    const done = refill(n, swapImages(n.content, ids))
    return done ? [done] : []
  })
}

/** 画像を上げる。回数の制限に当たったら、そこで止める（残りは、上げられなかった画像に数える）。 */
async function uploadImages(
  fetcher: typeof fetch,
  artifactId: string,
  images: Map<string, Uint8Array>,
  tally: Tally,
  onStage?: RunImport['onStage'],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  const total = images.size
  let done = 0
  let stopped = false
  for (const [placeholder, bytes] of images) {
    onStage?.({ stage: 'images', done, total })
    done++
    const type = sniffImage(bytes)
    if (stopped || !type) {
      tally.add(type ? 'imageFailed' : 'imageUnsupported')
      continue
    }
    const res = await fetcher(
      `/api/artifacts/${encodeURIComponent(artifactId)}/attachments?name=${encodeURIComponent(`image-${done}.${EXT[type]}`)}`,
      { method: 'POST', credentials: 'include', headers: { 'content-type': type }, body: bytes as BodyInit },
    ).catch(() => null)
    if (!res?.ok) {
      tally.add(res?.status === 413 ? 'imageTooLarge' : res?.status === 415 ? 'imageUnsupported' : 'imageFailed')
      // 回数の制限・止め・つながらない: 残りも上げない。
      if (!res || res.status === 429 || res.status === 503) stopped = true
      continue
    }
    const answer = (await res.json().catch(() => null)) as { id?: unknown } | null
    if (typeof answer?.id === 'string' && /^[0-9a-f]{32}$/.test(answer.id)) ids.set(placeholder, answer.id)
    else tally.add('imageFailed')
  }
  onStage?.({ stage: 'images', done: total, total })
  return ids
}

/** 作った文書を、ごみ箱へ（書けなかったとき。失敗しても、ここでは何もしない）。 */
async function trash(fetcher: typeof fetch, id: string): Promise<void> {
  await fetcher(`/api/artifacts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: { 'idempotency-key': crypto.randomUUID() },
  }).catch(() => undefined)
}

export async function runImport(input: RunImport): Promise<ImportResult> {
  // 作る・書く・捨てるので、一覧の控え（lib/memo.ts）も捨てる。
  const fetcher =
    input.fetcher ??
    (((path: string, init?: RequestInit) =>
      memoGuard(path, init?.method, () => fetch(path, init))) as unknown as typeof fetch)
  const { file, onStage } = input
  // 読む前に、大きさで断る（読む分のメモリーを使わない）。
  if (file.size > IMPORT_MAX_BYTES) throw new ImportError('tooLarge')
  onStage?.({ stage: 'reading' })
  // 「読んでいます」を描いてから、重い読みに入る（大きな Word は数秒かかる。読む間、画面の流れは止まる）。
  // 次の描画の枠の後まで待つ（setTimeout だけでは、描く前に読みが始まることがある。レビュー2回目）。
  await new Promise<void>((resolve) =>
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => setTimeout(resolve, 0))
      : setTimeout(resolve, 0),
  )
  const bytes = new Uint8Array(await file.arrayBuffer())
  const read = await readImportFile(file.name, bytes)
  // 仮の ID（36字）は、添付の ID（32字）より長いので、ここで上限の内なら、差し替えた後も内。
  if (serializeMarkdown(read.nodes).length > IMPORT_MAX_CHARS) throw new ImportError('tooLong')

  onStage?.({ stage: 'creating' })
  const created = await send(
    fetcher,
    '/api/docs',
    jsonPost({
      title: read.title,
      ...(input.folderId ? { folderId: input.folderId } : {}),
      ...(input.orgId ? { orgId: input.orgId } : {}),
    }),
  )
  if (!created.ok) throw new ImportError(problemOfStatus(created.status))
  const made = (await created.json().catch(() => null)) as {
    id?: unknown
    version?: unknown
    blocks?: unknown
  } | null
  if (typeof made?.id !== 'string') throw new ImportError('failed')
  const id = made.id
  try {
    const ids = await uploadImages(fetcher, id, read.images, read.tally, onStage)
    const nodes = swapImages(read.nodes, ids)
    if (nodes.length > 0) {
      onStage?.({ stage: 'writing' })
      const first = Array.isArray(made.blocks) && typeof made.blocks[0] === 'string' ? made.blocks[0] : null
      const markdown = serializeMarkdown(nodes)
      const op = first ? { op: 'replace_block', id: first, markdown } : { op: 'insert_after', after: null, markdown }
      const res = await send(
        fetcher,
        `/api/docs/${encodeURIComponent(id)}/edit`,
        jsonPost({ base_version: typeof made.version === 'number' ? made.version : 0, ops: [op] }),
      )
      if (res.status !== 200) throw new ImportError(problemOfStatus(res.status))
      const answer = (await res.json().catch(() => null)) as { markdown_losses?: { count?: unknown }[] } | null
      for (const loss of answer?.markdown_losses ?? []) read.tally.add('converted', Number(loss.count) || 0)
    }
  } catch (err) {
    await trash(fetcher, id)
    throw err instanceof ImportError ? err : new ImportError('failed')
  }
  return { id, title: read.title, dropped: read.tally.list() }
}
