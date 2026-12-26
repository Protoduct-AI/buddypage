// ファイルを上げる芯（TD-1。SPEC_files_v02 の 6.1・8.2・9.2 の F3・F4・F5、試作 TD-0 の (2)）。
//
// 画面の `PUT /api/artifacts/:id/files`（routes/files.ts）と、後で TD-6 のエージェントの券の道 `PUT /mcp/upload` が、
// **同じ `ingestFile` を呼ぶ**（決まりを2つに書かない）。呼ぶ側は、権限（だれが、どの文書に）だけを先に確かめ、
// 申告（ハッシュ・大きさ・名前）と本文を渡す。ここが、書き込み止め・上限・種類・流し込み・確かめ・確定・行を足す・
// 足した後の確かめを、全部する。
//
// 流れ（SPEC 6.1 の 1〜5）:
// 1. 本文を読む前に: 書き込み止め、申告の形、文書の種類、名前の終わり、組織の合計（TC-4）、申告の大きさ（技術の上限と
//    プランの上限。種類がまだ分からないので、画像の上限とファイルの上限の大きい方で見る）。
// 2. 頭の 4 KiB を読んで種類を決める（lib/attachments.ts の `sniffFile`）。断るものは、ここで断る（R2 に何も作らない）。
//    種類が分かったら、種類に応じた上限を当てる: **画像は画像の上限（10 MiB）、それ以外は 95 MiB とプランの上限**。
//    画像のほかは文書だけ（段1。画像は文書とスライド）。
// 3. 置く:
//    - 8 MiB 以下（箱1つに収まる）: 全部を箱に読み、ハッシュと長さを確かめてから、1回の `put`。鍵に同じ中身がもう
//      あれば `put` しない。
//    - それより大きい: R2 の「分けて上げる」を鍵 `sha256/<申告のハッシュ>` で始め、BYOB の読み手で 8 MiB の箱に直に読み、
//      **部品ごとにハッシュへ書いてから** `uploadPart`（部品は最後を除いて同じ 8 MiB）。全体の SHA-256 は
//      `crypto.DigestStream`。鍵に同じ中身がもうあれば始めない: 全部を読んでハッシュだけ計算し、合えば 5 へ
//      （読まずに行を足さない。F4）。
// 4. 長さとハッシュが申告と同じなら確定（`complete`・`put`）。違えば捨てる（`abort`）。**確かめ終わるまで、その鍵の中身は
//    変わらない**（F3。ほかの人の同じ鍵の中身を、偽の中身で上書きできない）。
// 5. 行を足す（lib/attachment-rows.ts。数・合計の上限は同じ文の中で数える）。足した後で、中身がまだあるかを確かめる
//    （無ければ、自分が足した行を戻して 503。完全に消す片づけと重なったとき）。
//
// R2 の同じ鍵への同時の書き込みは 1 秒に 1 回まで（越えると 429。https://developers.cloudflare.com/r2/platform/limits/ ）。
// 鍵が中身のハッシュなので、同じファイルを同時に上げると書き込みが断られうる。どの呼び出し（始める・部品・確定・`put`）で
// 断られるかは未確認なので、どれにも同じやり直しを当てる: 同じ鍵に中身がもうあるか（`head`。鍵は確かめた中身のハッシュ
// からしか作らないので、あれば同じ中身）を見て、あれば自分の分を捨てて「もうある」として続ける（始める・部品のときは、
// 残りを読んでハッシュを確かめてから）。無ければ短く待って数回だけやり直し、それでもだめなら捨てて 503。
//
// 記録（console）には、券・名前・ハッシュを出さない。

import {
  API_STATUS,
  type ApiErrorBody,
  type ArtifactKind,
  type OrgLimitErrorBody,
  type OrgLimits,
  apiError,
} from '@app/shared'
import { eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { artifacts } from '../db/schema'
import { addDraftStmt, draftByRefStmt, removeDraftRowStmt } from './attachment-rows'
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_DOC,
  FILE_MAX_BYTES,
  FILE_SNIFF_BYTES,
  type FileClass,
  type FileMediaType,
  attachmentIdOf,
  cleanUploadName,
  extensionOf,
  fileClassOf,
  refusedByName,
  sniffFile,
} from './attachments'
import { batchAll } from './d1'
import { NOT_FOUND_BODY } from './artifact-input'
import { checkLimits, limitProblem } from './limits'
import { contentKey } from './storage'

const MIB = 1024 * 1024
/** 箱（と、分けて上げるときの部品）の大きさ。部品は最後を除いて同じ大きさ（R2 の決まり。5 MiB 以上）。 */
export const UPLOAD_PART_BYTES = 8 * MIB
/** 同じ鍵への書き込みが断られたときに試す回数（初めの1回を含む）。 */
export const R2_WRITE_ATTEMPTS = 3
/** やり直しの前に待つ時間（ミリ秒。回ごと。これに 0〜100 ms の揺らぎを足す）。 */
export const R2_RETRY_DELAYS_MS: readonly number[] = [300, 700]

/** 画像を受ける文書の種類（今の画像の経路と同じ）。 */
export const IMAGE_TARGET_KINDS: readonly ArtifactKind[] = ['doc', 'slides']
/** 画像のほかのファイルを受ける文書の種類（段1は文書だけ）。 */
export const FILE_TARGET_KINDS: readonly ArtifactKind[] = ['doc']

const HASH_RE = /^[0-9a-f]{64}$/

// ---------------------------------------------------------------------------------------------
// 形
// ---------------------------------------------------------------------------------------------

/** 申告（画面は `X-Content-SHA256`・`Content-Length`・`?name=`、券の道は券の行の値）。 */
export interface UploadClaim {
  /** 中身の SHA-256（16進64字。大文字も受けて小文字にする）。 */
  sha256: string
  sizeBytes: number
  /** 上げる時の名前（掃除する前）。 */
  name: string | null | undefined
}

/** 上げる先（呼ぶ側が、権限を確かめ済み）。 */
export interface UploadTarget {
  artifactId: string
  orgId: string
  /** 文書の種類（`artifacts.kind`）。 */
  kind: string
  /** 行の `created_by`（利用者）。 */
  createdBy: string
}

/** 上げた答え（`PUT /files` の本文。TD-6 は `sha256` と `markdown` を足して返す）。 */
export interface FileView {
  /** 添付の ID（中身の SHA-256 の頭の32字）。文書には `[名前](attachment:ID)`（画像は `![名前](attachment:ID)`）。 */
  id: string
  mediaType: string
  sizeBytes: number
  /** 行の名前（同じ中身がもうあれば、最初の名前）。**画像には付けない**（画像の名前は出さない決まり）。 */
  name?: string
}

/** 呼ぶ側の答え。`body` はそのまま JSON で返す。 */
export type UploadRefusal = {
  ok: false
  status: 403 | 404 | 409 | 413 | 415 | 422 | 503
  body: ApiErrorBody | OrgLimitErrorBody | (ApiErrorBody & { max: number })
  headers?: Record<string, string>
}
export type IngestOutcome =
  | { ok: true; status: 200 | 201; file: FileView; sha256: string; fileClass: FileClass }
  | UploadRefusal
export type CheckOutcome = { ok: true; exists: true; file: FileView } | { ok: true; exists: false } | UploadRefusal

/** 全体の SHA-256 を、持たずに計算するもの（本番は `crypto.DigestStream`）。 */
export interface Sha256Sink {
  write(bytes: Uint8Array): Promise<void>
  /** 書き終えて、16進64字を返す。 */
  hex(): Promise<string>
}

/** 芯が外に頼るもの。 */
export interface UploadIo {
  /** 配置の設定と束ね（書き込み止め `WRITE_FREEZE`、上限の設定 `LIMIT_*`）。 */
  env: object
  db: DrizzleD1Database
  bucket: Pick<R2Bucket, 'put' | 'head' | 'createMultipartUpload'>
  now: () => number
  /** 無ければ `crypto.DigestStream`。 */
  hasher?: () => Sha256Sink
  /** やり直しの前に待つ（テストが差し替える）。 */
  sleep?: (ms: number) => Promise<void>
}

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

/** 本番の SHA-256（workerd の `crypto.DigestStream`。書いた分を持たない）。 */
export function digestStreamSink(): Sha256Sink {
  const Digest = (crypto as Crypto & { DigestStream?: typeof DigestStream }).DigestStream
  if (!Digest) throw new Error('crypto.DigestStream is not available here')
  const stream = new Digest('SHA-256')
  const writer = stream.getWriter()
  return {
    write: (bytes) => writer.write(bytes),
    async hex() {
      await writer.close()
      return toHex(await stream.digest)
    },
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------------------------
// 断る答え（エージェントに見せる文は英語だけ）
// ---------------------------------------------------------------------------------------------

const refusal = (status: UploadRefusal['status'], body: UploadRefusal['body'], headers?: Record<string, string>) =>
  ({ ok: false, status, body, ...(headers ? { headers } : {}) }) as const satisfies UploadRefusal

const R = {
  maintenance: () =>
    refusal(
      API_STATUS.unavailable,
      apiError('maintenance', 'Changes are paused for maintenance.', 'Try again in a few minutes.'),
      { 'Retry-After': '300' },
    ),
  badHash: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError(
        'invalid_sha256',
        'The SHA-256 of the file must be given as 64 hexadecimal characters.',
        'Compute the SHA-256 of the file (for example `shasum -a 256 FILE`) and send it again.',
      ),
    ),
  empty: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError('attachment_empty', 'The file is empty.', 'Send a file with at least one byte.'),
    ),
  badSize: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError('invalid_size', 'The size of the file must be a whole number of bytes.', 'Send the exact size.'),
    ),
  notDocument: (onlyImages: boolean) =>
    refusal(
      API_STATUS.unprocessable,
      onlyImages
        ? apiError(
            'not_a_document',
            'Files other than images can only be added to documents. Nothing was added.',
            'Open a document and try again, or add the image instead.',
          )
        : apiError(
            'not_a_document',
            'Files can only be added to documents (and images to slide decks).',
            'Open a document and try again.',
          ),
    ),
  refusedType: () =>
    refusal(
      415,
      apiError(
        'unsupported_media_type',
        'This kind of file cannot be added (web pages, SVG images and programs are refused). Nothing was added.',
        'Send a different file. The type is decided from the bytes of the file, not from its name.',
      ),
    ),
  tooLarge: (max: number, why: 'file' | 'image' | 'plan', limits: OrgLimits | null) => {
    const mib = Math.floor((max / MIB) * 10) / 10
    const message =
      why === 'image'
        ? `The image is larger than ${mib} MiB. Nothing was added.`
        : why === 'plan'
          ? `The file is larger than ${mib} MiB, the largest file this organization can add. Nothing was added.`
          : `The file is larger than ${mib} MiB. Nothing was added.`
    const fix =
      why === 'image'
        ? 'Make the image smaller, then try again.'
        : why === 'plan' && limits?.source === 'plan'
          ? 'Compress or split the file, or see Settings > Usage to change the plan.'
          : why === 'plan'
            ? 'Compress or split the file, or ask the administrator of this server to change LIMIT_FILE_MB.'
            : 'Compress or split the file, then try again.'
    return refusal(API_STATUS.tooLarge, { ...apiError('file_too_large', message, fix), max })
  },
  sizeMismatch: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError(
        'size_mismatch',
        'The file is not the size that was given. Nothing was saved.',
        'Upload the whole file again with its exact size.',
      ),
    ),
  hashMismatch: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError(
        'hash_mismatch',
        'The file does not match the SHA-256 that was given. Nothing was saved.',
        'Compute the SHA-256 of the file again and upload it again.',
      ),
    ),
  unavailable: () =>
    refusal(
      API_STATUS.unavailable,
      apiError(
        'attachment_unavailable',
        'We could not save the file right now. Nothing was added.',
        'Try again in a moment.',
      ),
    ),
  collision: () =>
    refusal(
      API_STATUS.conflict,
      apiError(
        'attachment_id_collision',
        'Another file with the same ID is already in this document. Nothing was added.',
        'Change the file slightly and upload again.',
      ),
    ),
  tooMany: () =>
    refusal(
      API_STATUS.unprocessable,
      apiError(
        'too_many_attachments',
        `A document can have up to ${ATTACHMENTS_PER_DOC} images and files.`,
        'Remove images and files that no version and no part of the text uses, or split the document.',
      ),
    ),
  notFound: () => refusal(API_STATUS.notFound, NOT_FOUND_BODY),
}

// ---------------------------------------------------------------------------------------------
// 1. 本文を読む前の確かめ（`check` と `PUT` の両方）
// ---------------------------------------------------------------------------------------------

/** 種類が分かる前に当てる上限と、種類が分かった後に当てる上限。 */
export interface UploadCaps {
  /** 画像のほか（動画・PDF・そのほか）: 技術の上限とプランの上限の小さい方。 */
  file: number
  /** 画像: 画像の上限（プランの上限は当てない。画像の決まりは変えない）。 */
  image: number
  /** `file` がプランの上限から来たか（断る文を分ける）。 */
  fileByPlan: boolean
}

export function capsFor(limits: OrgLimits): UploadCaps {
  const plan = limits.fileMaxBytes
  const byPlan = plan !== null && plan < FILE_MAX_BYTES
  return { file: byPlan ? plan : FILE_MAX_BYTES, image: ATTACHMENT_MAX_BYTES, fileByPlan: byPlan }
}

interface Prechecked {
  sha256: string
  sizeBytes: number
  name: string
  limits: OrgLimits
  caps: UploadCaps
  /** この文書が画像のほかも受けるか（文書は受ける。スライドは画像だけ）。 */
  takesFiles: boolean
}

/** 画像の名前の終わり（本文を読む前に、画像でありうるかを見るだけに使う。種類は中身で決める）。 */
const IMAGE_NAME_ENDINGS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp', 'avif'])
const mayBeImageName = (name: string) => {
  const ending = extensionOf(name)
  return ending === '' || IMAGE_NAME_ENDINGS.has(ending)
}

const MAINTENANCE = (env: object) => (env as { WRITE_FREEZE?: string }).WRITE_FREEZE === '1'

async function precheck(io: UploadIo, target: UploadTarget, claim: UploadClaim): Promise<Prechecked | UploadRefusal> {
  if (MAINTENANCE(io.env)) return R.maintenance()
  const sha256 = typeof claim.sha256 === 'string' ? claim.sha256.trim().toLowerCase() : ''
  if (!HASH_RE.test(sha256)) return R.badHash()
  if (!Number.isSafeInteger(claim.sizeBytes) || claim.sizeBytes < 0) return R.badSize()
  if (claim.sizeBytes === 0) return R.empty()
  const takesImages = (IMAGE_TARGET_KINDS as readonly string[]).includes(target.kind)
  const takesFiles = (FILE_TARGET_KINDS as readonly string[]).includes(target.kind)
  if (!takesImages && !takesFiles) return R.notDocument(false)
  const name = cleanUploadName(claim.name)
  if (refusedByName(name)) return R.refusedType()
  const allowance = await checkLimits(io.env, io.db, target.orgId, {
    attachment: { contentHash: sha256, sizeBytes: claim.sizeBytes },
  })
  if (!allowance.ok) return refusal(allowance.status, allowance.body)
  const caps = capsFor(allowance.limits)
  // 種類はまだ分からない: 受けうる種類の上限の大きい方で見る（スライドは画像だけ）。
  const most = takesFiles ? Math.max(caps.file, caps.image) : caps.image
  if (claim.sizeBytes > most) {
    if (!takesFiles) return R.tooLarge(caps.image, 'image', allowance.limits)
    if (caps.file >= caps.image) return R.tooLarge(caps.file, caps.fileByPlan ? 'plan' : 'file', allowance.limits)
    return R.tooLarge(caps.image, 'image', allowance.limits)
  }
  // プランの上限が画像の上限より小さいとき、申告がファイルの上限を越えると、通りうるのは画像だけ。名前の終わりが画像で
  // ないなら、本文を読まずにここで断る（`check` も同じ答えになる）。名前に終わりが無い・画像の終わりなら、頭を読んで
  // 種類で決める（種類は中身で決まる。画像の終わりでない名前の画像は、ここで断られる）。
  if (takesFiles && claim.sizeBytes > caps.file && !mayBeImageName(name)) {
    return R.tooLarge(caps.file, caps.fileByPlan ? 'plan' : 'file', allowance.limits)
  }
  return { sha256, sizeBytes: claim.sizeBytes, name, limits: allowance.limits, caps, takesFiles }
}

/** 種類が分かった後: 種類に応じた上限と、受ける文書の種類。 */
function admit(pre: Prechecked, fileClass: FileClass): UploadRefusal | null {
  if (fileClass === 'image') {
    return pre.sizeBytes > pre.caps.image ? R.tooLarge(pre.caps.image, 'image', pre.limits) : null
  }
  if (!pre.takesFiles) return R.notDocument(true)
  if (pre.sizeBytes > pre.caps.file) return R.tooLarge(pre.caps.file, pre.caps.fileByPlan ? 'plan' : 'file', pre.limits)
  return null
}

const viewOf = (row: {
  contentHash: string
  mediaType: string
  sizeBytes: number
  fileName: string | null
}): FileView => {
  const view: FileView = { id: attachmentIdOf(row.contentHash), mediaType: row.mediaType, sizeBytes: row.sizeBytes }
  if (fileClassOf(row.mediaType) !== 'image') view.name = row.fileName ?? cleanUploadName(null)
  return view
}

/**
 * `POST /files/check` の中身: 上げる前に分かる断り（大きさ・名前・上限・種類の文書）と、**同じ文書に同じ中身の行が
 * もうあるか**（あれば上げなくてよい）。ほかの文書・組織に同じ中身があっても `exists: false`（F4。ハッシュを知っている
 * だけの人に、上げるのを省かせない）。
 */
export async function checkFile(io: UploadIo, target: UploadTarget, claim: UploadClaim): Promise<CheckOutcome> {
  const sha256 = typeof claim.sha256 === 'string' ? claim.sha256.trim().toLowerCase() : ''
  if (HASH_RE.test(sha256)) {
    const [row] = await draftByRefStmt(io.db, target.artifactId, attachmentIdOf(sha256))
    if (row && row.contentHash === sha256) return { ok: true, exists: true, file: viewOf(row) }
  }
  const pre = await precheck(io, target, claim)
  if ('ok' in pre) return pre
  return { ok: true, exists: false }
}

// ---------------------------------------------------------------------------------------------
// 2〜4. 読む・確かめる・置く
// ---------------------------------------------------------------------------------------------

class SizeMismatch extends Error {
  constructor() {
    super('size_mismatch')
    this.name = 'SizeMismatch'
  }
}

/**
 * 本文を箱に読む。workerd の本文はバイトの流れなので BYOB の読み手で箱に直に読む（4 KiB ずつの読みを避ける）。
 * BYOB の読みは箱を移す（transfer）ので、読むたびに箱を作り直す。バイトの流れでないとき（テストの実行環境）は、
 * ふつうの読み手から箱に写す。読んだ合計が申告を越えたら `SizeMismatch`。
 */
class BoxReader {
  box: Uint8Array
  fill = 0
  total = 0
  eof = false
  private readonly byob: ReadableStreamBYOBReader | null = null
  private readonly plain: ReadableStreamDefaultReader<Uint8Array> | null = null
  private rest: Uint8Array | null = null

  constructor(
    body: ReadableStream<Uint8Array>,
    size: number,
    private readonly limit: number,
  ) {
    this.box = new Uint8Array(size)
    try {
      this.byob = body.getReader({ mode: 'byob' })
    } catch {
      this.plain = body.getReader()
    }
  }

  /** 箱が `upto` バイトになるまで（か、終わりまで）読む。 */
  async fillTo(upto: number): Promise<void> {
    while (this.fill < upto && !this.eof) {
      const n = await this.readInto(upto)
      if (n === 0) {
        this.eof = true
        break
      }
      this.fill += n
      this.total += n
      if (this.total > this.limit) throw new SizeMismatch()
    }
  }

  private async readInto(upto: number): Promise<number> {
    if (this.byob) {
      const { done, value } = await this.byob.read(new Uint8Array(this.box.buffer, this.fill, upto - this.fill))
      if (value) this.box = new Uint8Array(value.buffer)
      return done || !value ? 0 : value.byteLength
    }
    let chunk = this.rest
    this.rest = null
    while (!chunk || chunk.byteLength === 0) {
      const r = await (this.plain as ReadableStreamDefaultReader<Uint8Array>).read()
      if (r.done) return 0
      chunk = r.value
    }
    const take = Math.min(chunk.byteLength, upto - this.fill)
    this.box.set(chunk.subarray(0, take), this.fill)
    if (take < chunk.byteLength) this.rest = chunk.subarray(take)
    return take
  }

  /** 箱が満ちた後に、もう続きが無いか（申告より長い本文を見つける）。 */
  async ended(): Promise<boolean> {
    if (this.eof) return true
    if (this.byob) {
      const { done, value } = await this.byob.read(new Uint8Array(1))
      if (done || !value || value.byteLength === 0) {
        this.eof = true
        return true
      }
      return false
    }
    if (this.rest && this.rest.byteLength > 0) return false
    for (;;) {
      const r = await (this.plain as ReadableStreamDefaultReader<Uint8Array>).read()
      if (r.done) {
        this.eof = true
        return true
      }
      if (r.value.byteLength > 0) return false
    }
  }

  async cancel(): Promise<void> {
    await (this.byob ?? this.plain)?.cancel().catch(() => undefined)
  }
}

type Settled<T> = { state: 'written'; value: T } | { state: 'present' } | { state: 'failed' }

/** 同じ鍵に、同じ大きさの中身がもうあるか（鍵は確かめた中身のハッシュからしか作らないので、あれば同じ中身）。 */
async function presentAt(io: UploadIo, key: string, sizeBytes: number): Promise<boolean> {
  try {
    const head = await io.bucket.head(key)
    return head !== null && head.size === sizeBytes
  } catch {
    return false
  }
}

/**
 * 同じ鍵への書き込み（分けて上げるの「始める」「部品」「確定」と、`put`）を、断られたらやり直す（SPEC 6.1 の 3。
 * どの呼び出しで 429 が返るかは未確認なので、どれにも同じやり直しを当てる）。断られるたびに、同じ鍵に同じ大きさの中身が
 * もうあるかを見て、あれば `present`（ほかの人が同じ中身を確定した）。
 */
async function settleWrite<T>(
  io: UploadIo,
  key: string,
  sizeBytes: number,
  write: () => Promise<T>,
): Promise<Settled<T>> {
  const sleep = io.sleep ?? defaultSleep
  for (let attempt = 0; attempt < R2_WRITE_ATTEMPTS; attempt++) {
    try {
      return { state: 'written', value: await write() }
    } catch {
      // 429（同じ鍵へは 1 秒に 1 回）など。下で、もうあるかを見る。
    }
    if (await presentAt(io, key, sizeBytes)) return { state: 'present' }
    if (attempt + 1 < R2_WRITE_ATTEMPTS) {
      await sleep((R2_RETRY_DELAYS_MS[attempt] ?? 1000) + Math.floor(Math.random() * 100))
    }
  }
  return { state: 'failed' }
}

type Stored = { ok: true; mediaType: FileMediaType; fileClass: FileClass } | UploadRefusal

/** 本文を読み、種類を決め、確かめてから R2 に置く（2〜4）。 */
async function storeVerified(io: UploadIo, pre: Prechecked, body: ReadableStream<Uint8Array>): Promise<Stored> {
  const key = contentKey(pre.sha256)
  const reader = new BoxReader(body, Math.min(UPLOAD_PART_BYTES, pre.sizeBytes), pre.sizeBytes)
  let upload: R2MultipartUpload | null = null
  try {
    // 2. 頭で種類を決める（R2 には、まだ何も作らない）。
    await reader.fillTo(Math.min(FILE_SNIFF_BYTES, pre.sizeBytes))
    if (reader.eof && reader.total !== pre.sizeBytes) return R.sizeMismatch()
    const sniff = sniffFile(reader.box.subarray(0, Math.min(reader.fill, FILE_SNIFF_BYTES)))
    if (!sniff.ok) {
      await reader.cancel()
      return R.refusedType()
    }
    const refused = admit(pre, sniff.fileClass)
    if (refused) {
      await reader.cancel()
      return refused
    }
    const httpMetadata = { contentType: sniff.mediaType }

    if (pre.sizeBytes <= UPLOAD_PART_BYTES) {
      // 3a. 箱1つに収まる: 全部を読んで確かめてから、1回で置く（確かめる前に鍵へ書かない）。
      await reader.fillTo(reader.box.byteLength)
      if (!(await reader.ended()) || reader.total !== pre.sizeBytes) {
        await reader.cancel()
        return R.sizeMismatch()
      }
      const bytes = reader.box.subarray(0, reader.fill)
      const hash = toHex(await crypto.subtle.digest('SHA-256', bytes))
      if (hash !== pre.sha256) return R.hashMismatch()
      // 同じ鍵に中身がもうあれば、置かない（確かめ終わったので、行を足してよい。F4）。
      if (await presentAt(io, key, pre.sizeBytes)) {
        return { ok: true, mediaType: sniff.mediaType, fileClass: sniff.fileClass }
      }
      const put = await settleWrite(io, key, pre.sizeBytes, () => io.bucket.put(key, bytes, { httpMetadata }))
      if (put.state === 'failed') {
        console.error('files: storing a file failed')
        return R.unavailable()
      }
      return { ok: true, mediaType: sniff.mediaType, fileClass: sniff.fileClass }
    }

    // 3b. 分けて上げる（鍵は申告のハッシュ。確定するまで、その鍵の中身は変わらない）。
    // 同じ鍵に中身がもうあれば始めない: 本文は全部読んでハッシュだけ計算し、合えば 5 へ（読まずに行を足さない。F4）。
    // 途中で、ほかの人が同じ中身を確定したと分かったとき（始める・部品が断られて、鍵を見たらあった）も、自分の分を捨てて
    // ハッシュだけの読みに移る。
    const hasher = (io.hasher ?? digestStreamSink)()
    if (!(await presentAt(io, key, pre.sizeBytes))) {
      const started = await settleWrite(io, key, pre.sizeBytes, () =>
        io.bucket.createMultipartUpload(key, { httpMetadata }),
      )
      if (started.state === 'failed') {
        await reader.cancel()
        console.error('files: starting a multipart upload failed')
        return R.unavailable()
      }
      if (started.state === 'written') upload = started.value
    }
    const parts: R2UploadedPart[] = []
    for (;;) {
      await reader.fillTo(reader.box.byteLength)
      if (reader.fill > 0) {
        const part = reader.fill === reader.box.byteLength ? reader.box : reader.box.subarray(0, reader.fill)
        // ハッシュへは、次の読みで箱が移る前に書き終える。部品のやり直しは、次を読む前なので同じ箱を送り直せる。
        await hasher.write(part)
        if (upload) {
          const current = upload
          const sent = await settleWrite(io, key, pre.sizeBytes, () => current.uploadPart(parts.length + 1, part))
          if (sent.state === 'failed') {
            await current.abort().catch(() => undefined)
            upload = null
            await reader.cancel()
            console.error('files: uploading a part failed')
            return R.unavailable()
          }
          if (sent.state === 'present') {
            await current.abort().catch(() => undefined)
            upload = null
          } else {
            parts.push(sent.value)
          }
        }
        reader.fill = 0
      }
      if (reader.eof) break
    }
    const hash = await hasher.hex()
    if (reader.total !== pre.sizeBytes || hash !== pre.sha256) {
      if (upload) await upload.abort().catch(() => undefined)
      upload = null
      return reader.total !== pre.sizeBytes ? R.sizeMismatch() : R.hashMismatch()
    }
    // 鍵に同じ中身がもうある（始めなかった・途中で捨てた）: 置かずに 5 へ（5 が、中身がまだあるかを確かめ直す）。
    if (!upload) return { ok: true, mediaType: sniff.mediaType, fileClass: sniff.fileClass }
    // 4. ここで初めて鍵の中身が入れ替わる（F3）。
    const done = upload
    const completed = await settleWrite(io, key, pre.sizeBytes, () => done.complete(parts))
    if (completed.state !== 'written') await done.abort().catch(() => undefined)
    upload = null
    if (completed.state === 'failed') {
      console.error('files: completing a multipart upload failed')
      return R.unavailable()
    }
    return { ok: true, mediaType: sniff.mediaType, fileClass: sniff.fileClass }
  } catch (err) {
    if (upload) await upload.abort().catch(() => undefined)
    await reader.cancel()
    if (err instanceof SizeMismatch) return R.sizeMismatch()
    console.error('files: reading or storing a file failed')
    return R.unavailable()
  }
}

// ---------------------------------------------------------------------------------------------
// 全部（1〜5）
// ---------------------------------------------------------------------------------------------

/**
 * ファイルを上げる芯（画面の `PUT /files` と、TD-6 の `PUT /mcp/upload` が呼ぶ）。
 * 呼ぶ前に: だれが・どの文書に上げてよいか（権限）を確かめておく。`body` は本文（無ければ null）。
 * 答え: 201（足した）・200（同じ中身の行がもうあった。名前は最初のまま）か、断る答え（`status` と `body`）。
 */
export async function ingestFile(
  io: UploadIo,
  target: UploadTarget,
  claim: UploadClaim,
  body: ReadableStream<Uint8Array> | null,
): Promise<IngestOutcome> {
  const pre = await precheck(io, target, claim)
  if ('ok' in pre) return pre
  if (!body) return R.sizeMismatch()
  const stored = await storeVerified(io, pre, body)
  if (!stored.ok) return stored
  return addRow(io, target, pre, stored.mediaType, stored.fileClass)
}

/** 5. 行を足し、足した後に中身がまだあるかを確かめる。 */
async function addRow(
  io: UploadIo,
  target: UploadTarget,
  pre: Prechecked,
  mediaType: FileMediaType,
  fileClass: FileClass,
): Promise<IngestOutcome> {
  const { db } = io
  const key = contentKey(pre.sha256)
  const ref = attachmentIdOf(pre.sha256)
  const rowId = crypto.randomUUID()
  const insert = addDraftStmt(db, {
    rowId,
    artifactId: target.artifactId,
    orgId: target.orgId,
    contentHash: pre.sha256,
    mediaType,
    sizeBytes: pre.sizeBytes,
    // 画像の名前は記録だけ（今の画像の経路と同じ。答えには出さない）。
    fileName: pre.name,
    createdBy: target.createdBy,
    now: io.now(),
    kinds: fileClass === 'image' ? IMAGE_TARGET_KINDS : FILE_TARGET_KINDS,
    limits: pre.limits,
  })
  // 同じ中身の取り消し（ほかの人の「一覧」の片づけなど）と重なると、足した行が答える前に消えることがある。最後に行が
  // まだあるかを確かめ、無ければ1度だけ足し直す（画像の経路と同じ）。
  let row: Awaited<ReturnType<typeof draftByRefStmt>>[number] | undefined
  for (let attempt = 1; ; attempt++) {
    const [, found, state] = await batchAll(db, [
      insert,
      draftByRefStmt(db, target.artifactId, ref),
      db.select({ deletedAt: artifacts.deletedAt }).from(artifacts).where(eq(artifacts.id, target.artifactId)).limit(1),
    ])
    row = found[0]
    if (row && row.contentHash !== pre.sha256) return R.collision()
    if (!row) {
      if (!state[0] || state[0].deletedAt !== null) return R.notFound()
      const hit = await limitProblem(db, target.orgId, pre.limits, {
        attachment: { contentHash: pre.sha256, sizeBytes: pre.sizeBytes },
      })
      if (hit) return refusal(API_STATUS.forbidden, hit)
      return R.tooMany()
    }
    // 足した後で、中身がまだあるか（完全に消す片づけと重なったとき）。無ければ、自分が足した行を戻して 503。
    let present = false
    try {
      const head = await io.bucket.head(key)
      present = head !== null && head.size === pre.sizeBytes
    } catch {
      present = false
    }
    if (!present) {
      if (row.rowId === rowId) await removeDraftRowStmt(db, rowId)
      console.error('files: the stored content was gone after the row was added')
      return R.unavailable()
    }
    if (attempt >= 2) break
    const [still] = await draftByRefStmt(db, target.artifactId, ref)
    if (still) break
  }
  const created = row.rowId === rowId
  return { ok: true, status: created ? 201 : 200, file: viewOf(row), sha256: pre.sha256, fileClass }
}
