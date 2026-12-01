// 取り込み（T2b-11）の決まりと、結果の形。画面（index.tsx）も読むので、重い部品は読み込まない。

/** ファイルの大きさの上限（SPEC v08 T2b-11）。 */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024
/** zip を展開した大きさの合計の上限（X14。仮）。 */
export const IMPORT_MAX_UNZIPPED_BYTES = 50 * 1024 * 1024
/** zip の中のファイルの数の上限（X14。仮）。 */
export const IMPORT_MAX_ZIP_ENTRIES = 2_000
/**
 * 本文の Markdown の字数の上限。文書を作る道（doc_create・doc_edit）の1回の上限と同じ
 * （packages/api の EDIT_LIMITS.maxTotalChars）。越えるものは、何も作らずに断る。
 */
export const IMPORT_MAX_CHARS = 200_000
/** Word から作った HTML の字数の上限（本文の上限の 50 倍。越えるものは、HTML を読む前に tooLong で断る）。 */
export const IMPORT_MAX_HTML_CHARS = IMPORT_MAX_CHARS * 50
/**
 * 1回の取り込みで上げる画像の数の上限（仮）。文書の添付の上限（300。packages/api の ATTACHMENTS_PER_DOC）より小さく、
 * 書き込みの回数の制限（1分 120 回）に当たりにくい数。越えた分は入れずに、一覧に出す。
 */
export const IMPORT_MAX_IMAGES = 100
/** 1つの画像の上限（サーバーの添付の上限と同じ。doc/images.ts の IMAGE_MAX_BYTES）。 */
export const IMPORT_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** 題の字数の上限（packages/api の TITLE_MAX_CHARS）。 */
export const IMPORT_TITLE_MAX = 200

/** ファイルを選ぶ窓の `accept`。 */
export const IMPORT_ACCEPT = [
  '.md',
  '.markdown',
  '.docx',
  '.zip',
  'text/markdown',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
].join(',')

/** 取り込めずに断った理由（何も作らない）。 */
export type ImportProblem =
  /** 5 MiB を越える。 */
  | 'tooLarge'
  /** Markdown・Word・書き出しの束のどれでもない。 */
  | 'unsupported'
  /** 読めない（壊れた zip、Word として読めない、UTF-8 でない、など）。 */
  | 'broken'
  /** 展開すると大きすぎる（zip 爆弾を含む）。 */
  | 'tooBigUnzipped'
  /** zip の中のファイルが多すぎる。 */
  | 'tooManyFiles'
  /** 束（.zip）に Markdown が1つだけ、ではない。 */
  | 'noMarkdownInZip'
  /** 本文が長すぎる（IMPORT_MAX_CHARS）。 */
  | 'tooLong'
  /** 文書を作れない（権限、書き込み止め、回数の制限、つながらない）。 */
  | 'forbidden'
  | 'rateLimited'
  | 'failed'

export class ImportError extends Error {
  constructor(readonly problem: ImportProblem) {
    super(problem)
    this.name = 'ImportError'
  }
}

/** 取り込みの後に見せる「入れなかったもの・形を変えたもの」の種類。 */
export type DroppedKind =
  /** 危ないリンク（http・https・mailto・# 以外）。リンクを外し、文字は残した。 */
  | 'unsafeLink'
  /** 知らない部品（スクリプト、埋め込み、フォームなど）。中身ごと落とした。 */
  | 'unknownPart'
  /** Word の中の、読めなかった部品（Word を読む部品の知らせの数）。 */
  | 'wordPart'
  /** 決まりに合わない塊（入れ子が深すぎる、など）。 */
  | 'block'
  /** メンション（人の ID は取り込まない。「@」の文字にした）。 */
  | 'mention'
  /** 外の URL の画像（取りに行かない。リンクにした）。 */
  | 'imageExternal'
  /** ファイルの中に無い画像（道だけの画像、別の文書の添付）。 */
  | 'imageMissing'
  /** 使えない形式の画像（SVG、EMF など）。 */
  | 'imageUnsupported'
  /** 大きすぎる画像（10 MiB を越える）。 */
  | 'imageTooLarge'
  /** 多すぎる画像（IMPORT_MAX_IMAGES を越えた分）。 */
  | 'imageTooMany'
  /** 上げられなかった画像（回数の制限、つながらない、など）。 */
  | 'imageFailed'
  /** Markdown を読むときに形を変えたもの（HTML を文字にした、など。@app/editor の READ_NOTES）。 */
  | 'converted'

export interface DroppedItem {
  kind: DroppedKind
  count: number
}

/** 一覧に出す順。 */
export const DROPPED_ORDER: readonly DroppedKind[] = [
  'unknownPart',
  'unsafeLink',
  'wordPart',
  'block',
  'mention',
  'imageExternal',
  'imageMissing',
  'imageUnsupported',
  'imageTooLarge',
  'imageTooMany',
  'imageFailed',
  'converted',
]

/** 数を足していく入れ物。 */
export class Tally {
  private readonly counts = new Map<DroppedKind, number>()
  add(kind: DroppedKind, n = 1): void {
    if (n > 0) this.counts.set(kind, (this.counts.get(kind) ?? 0) + n)
  }
  get(kind: DroppedKind): number {
    return this.counts.get(kind) ?? 0
  }
  list(): DroppedItem[] {
    return DROPPED_ORDER.filter((k) => this.get(k) > 0).map((kind) => ({ kind, count: this.get(kind) }))
  }
}

/** 取り込みの結果。 */
export interface ImportResult {
  id: string
  title: string
  dropped: DroppedItem[]
}

/** 進み具合（画面が読み上げにも出す）。 */
export type ImportStage =
  | { stage: 'reading' }
  | { stage: 'creating' }
  | { stage: 'images'; done: number; total: number }
  | { stage: 'writing' }
