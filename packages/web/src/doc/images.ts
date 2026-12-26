// 文書の画像（T2a-7）: 上げる・描く URL・断られたときの言葉。
//
// - 文書の画像が持つのは添付の ID だけ（@app/editor）。描く URL は、ここで作る（その文書の添付の経路。公開リンクの
//   画面は、リンクの添付の経路）。外の URL は作らない。
// - 上げるのは XMLHttpRequest（fetch では上げる進み具合が取れないため）。止め置きの Glance の
//   `uploadWithProgress.ts`（MIT。NOTICE の 1.1）の作りを、1つのファイルを本文のまま送る形に書き直した
//   （multipart・フォルダ・D1 の印は使わない）。Cookie は同じオリジンなので付く。CSRF の守りは Origin を見る
//   （ブラウザーが付ける）。
// - 送る前に、種類と大きさを手元でも確かめる（サーバーも、中身の頭のバイトで確かめる。こちらは早く知らせるため）。
import { t } from '@/i18n'
import { limitTextOf } from '@/lib/limit-text'
import { ApiError, api } from '@/lib/api'
import { settleRoom } from '@/lib/room-settle'

/** サーバーの上限と同じ（packages/api/src/lib/attachments.ts の ATTACHMENT_MAX_BYTES）。 */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** 受ける種類（サーバーが中身で確かめる種類と同じ。SVG は受けない）。 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'] as const
/** ファイルを選ぶ窓の `accept`。 */
export const IMAGE_ACCEPT = IMAGE_TYPES.join(',')

const ID = /^[0-9a-f]{32}$/

/** 文書の画像の URL（その文書の添付だけ）。ID の形が違えば null（描かない）。 */
export function attachmentUrl(artifactId: string, attachment: string): string | null {
  const id = attachment.toLowerCase()
  if (!ID.test(id)) return null
  return `/api/artifacts/${encodeURIComponent(artifactId)}/attachments/${id}`
}

/** 公開リンクの画面の画像の URL（リンクが指す版の添付だけ）。 */
export function publicAttachmentUrl(token: string, attachment: string): string | null {
  const id = attachment.toLowerCase()
  if (!ID.test(id)) return null
  return `/s/${encodeURIComponent(token)}/attachments/${id}`
}

export type ImageProblem = 'tooLarge' | 'unsupported' | 'tooMany' | 'forbidden' | 'gone' | 'failed' | 'limit'

export class ImageUploadError extends Error {
  constructor(
    readonly problem: ImageProblem,
    /** 組織の添付の合計の上限で断られたとき（TC-4）の文。 */
    readonly limitText: string | null = null,
  ) {
    super(problem)
    this.name = 'ImageUploadError'
  }
}

/** 送る前の確かめ。問題が無ければ null。 */
export function checkImageFile(file: File): ImageProblem | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return 'unsupported'
  if (file.size > IMAGE_MAX_BYTES) return 'tooLarge'
  if (file.size === 0) return 'unsupported'
  return null
}

/** 断られた理由を、画面の言葉に。 */
export function imageProblemText(problem: ImageProblem, limitText: string | null = null): string {
  switch (problem) {
    case 'limit':
      return limitText ?? t('limit.other')
    case 'tooLarge':
      return t('doc.image.tooLarge', { limit: '10 MiB' })
    case 'unsupported':
      return t('doc.image.unsupported')
    case 'tooMany':
      return t('doc.image.tooMany')
    case 'forbidden':
      return t('doc.image.forbidden')
    case 'gone':
      return t('doc.image.gone')
    default:
      return t('doc.image.failed')
  }
}

/** サーバーの答え（状態と本文の `error`）から、理由を決める。 */
export function problemOf(status: number, error: string | null): ImageProblem {
  if (status === 413 || error === 'attachment_too_large') return 'tooLarge'
  if (status === 415 || error === 'unsupported_media_type' || error === 'not_a_document') return 'unsupported'
  if (error === 'too_many_attachments') return 'tooMany'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'gone'
  return 'failed'
}

export interface UploadedImage {
  id: string
  mediaType: string
  sizeBytes: number
  /** 新しく上げた（201）か。同じ中身が、もうこの文書にあった（200）なら false（T2b-5: 取り消しを出さない）。 */
  created: boolean
}

/** 画像を1つ上げる。`onProgress` は 0〜100。失敗は `ImageUploadError`。 */
export function uploadImage(
  artifactId: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<UploadedImage> {
  const before = checkImageFile(file)
  if (before) return Promise.reject(new ImageUploadError(before))
  const name = file.name ? `?name=${encodeURIComponent(file.name)}` : ''
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/artifacts/${encodeURIComponent(artifactId)}/attachments${name}`)
    xhr.withCredentials = true
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        body = null
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const answer = body as Partial<UploadedImage> | null
        if (answer && typeof answer.id === 'string' && ID.test(answer.id)) {
          resolve({
            id: answer.id,
            mediaType: String(answer.mediaType),
            sizeBytes: Number(answer.sizeBytes),
            created: xhr.status === 201,
          })
        } else {
          reject(new ImageUploadError('failed'))
        }
        return
      }
      const error = (body as { error?: unknown } | null)?.error
      const limit = limitTextOf(body)
      if (limit) {
        reject(new ImageUploadError('limit', limit))
        return
      }
      reject(new ImageUploadError(problemOf(xhr.status, typeof error === 'string' ? error : null)))
    }
    xhr.onerror = () => reject(new ImageUploadError('failed'))
    xhr.onabort = () => reject(new ImageUploadError('failed'))
    xhr.send(file)
  })
}

/** 画像のファイルの代替の文字の初めの値（名前から拡張子を除いたもの）。 */
export function altFromName(name: string): string {
  return name.replace(/\.[a-z0-9]{1,5}$/i, '').trim()
}

// ---- 取り消し・一覧・片づけ（T2b-5。packages/api/src/routes/attachments.ts） ------------------------------

/** 一覧の1行。 */
export interface DocImage {
  id: string
  mediaType: string
  sizeBytes: number
  createdAt: number
  /** 今の中身が使っているか。 */
  inBody: boolean
  /** 保存した版のどれかに入っているか（入っていれば、取り消せない）。 */
  inVersion: boolean
}

export interface DocImageList {
  images: DocImage[]
  limit: number
}

const base = (artifactId: string) => `/api/artifacts/${encodeURIComponent(artifactId)}/attachments`

export function listImages(artifactId: string): Promise<DocImageList> {
  return api.get<DocImageList>(base(artifactId))
}

export type RemoveProblem = 'inBody' | 'inVersion' | 'forbidden' | 'gone' | 'failed'

export class ImageRemoveError extends Error {
  constructor(readonly problem: RemoveProblem) {
    super(problem)
    this.name = 'ImageRemoveError'
  }
}

const removeProblemOf = (err: unknown): RemoveProblem => {
  if (!(err instanceof ApiError)) return 'failed'
  if (err.message === 'attachment_in_body') return 'inBody'
  if (err.message === 'attachment_in_version') return 'inVersion'
  if (err.status === 403) return 'forbidden'
  if (err.status === 404) return 'gone'
  return 'failed'
}

/** 1つ取り消す。失敗は `ImageRemoveError`。 */
export async function removeImage(artifactId: string, id: string): Promise<void> {
  if (!ID.test(id)) throw new ImageRemoveError('gone')
  // TY-1 の S4: サーバーは、今の中身が指す画像かを部屋に聞く。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
  await settleRoom(artifactId)
  try {
    await api.delete(`${base(artifactId)}/${id}`)
  } catch (err) {
    throw new ImageRemoveError(removeProblemOf(err))
  }
}

/** 使っていない画像を、まとめて取り消す（サーバーは1回に決まった数まで。残りがあれば続けて呼ぶ）。 */
export async function cleanupImages(artifactId: string): Promise<{ removed: number }> {
  let removed = 0
  // TY-1 の S4: 使っていないかは、部屋の今の中身で決まる。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
  await settleRoom(artifactId)
  // 残りがある限り続ける。進まなくなったら止める（ほかの人が同時に使い始めたなど）。
  for (let round = 0; round < 20; round++) {
    let answer: { removed: string[]; remaining: number }
    try {
      answer = await api.post<{ removed: string[]; remaining: number }>(`${base(artifactId)}/cleanup`)
    } catch (err) {
      throw new ImageRemoveError(removeProblemOf(err))
    }
    removed += answer.removed.length
    if (answer.remaining === 0 || answer.removed.length === 0) break
  }
  return { removed }
}

/**
 * 上げた直後の取り消し: 本文から外した後、部屋が外した変更を受けるまで、少し待って取り消し直す。
 * `waits` は待つ時間（ミリ秒）の並び（テストが短くする）。
 */
export async function removeJustUploaded(
  artifactId: string,
  id: string,
  waits: readonly number[] = [150, 300, 600, 1200, 2000],
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await removeImage(artifactId, id)
      return
    } catch (err) {
      const inBody = err instanceof ImageRemoveError && err.problem === 'inBody'
      if (!inBody || i >= waits.length) throw err
      await new Promise((resolve) => setTimeout(resolve, waits[i]))
    }
  }
}

/** 取り消せなかった理由を、画面の言葉に。 */
export function removeProblemText(problem: RemoveProblem): string {
  switch (problem) {
    case 'inBody':
      return t('doc.images.problem.inBody')
    case 'inVersion':
      return t('doc.images.problem.inVersion')
    case 'forbidden':
      return t('doc.images.problem.forbidden')
    case 'gone':
      return t('doc.images.problem.gone')
    default:
      return t('doc.images.problem.failed')
  }
}
