// 中身の検査（SPEC 6.2「中身の検査」「検査の結果は3通り」、9.2「同時編集の入れ物への直接の書き込み」）。
//
// 同時編集の入れ物（Yjs）には、画面を通さずに直接書ける。だから、**部屋が、当てる前に、更新の中身を確かめる。**
// このファイルは T1-4a だけが持つ。段2a（文書）・段3a（ボード）は、`ContentRules` を実装した検査を
// src/doc/・src/board/ に書き、下の `rulesFor` に足す（そのとき `ROOM_RULES_VERSION` を進める）。
//
// **検査の結果は3通り**（`RulesVerdict`）:
//   accept  通す。
//   reject  断って、画面に手元の文書を捨てさせる。**安全でない中身（禁じた種類、危ない URL）だけ。**
//   hold    「確かめられない」（隣の中身が部屋にまだ無い、など）。捨てさせない。保留として保存し、当てた後に
//           確かめる（`afterApply`）。正しい利用者の、切れていた間の編集を消さないため。
// 段1の検査は accept と reject しか返さない（段1の形は、当てる前に全部確かめられる）。
//
// 段1の中身（SPEC 5.3）:
//   文書   `DOC_TEXT_FIELD`（"body"）という名前の、素の文字の欄（Y.Text）1つだけ。
//   ボード 空。どの書き込みも断る。
// 段3a（T3a-2・T3a-2b）: ボードは `src/board/rules.ts`（決まりの版 `BOARD_RULES_TARGET`＝`elementsKv`。要素の配列の構造
// （`@app/ykv` の形）と、`@app/board` の `checkElement`）。段1の空のボード（版 1）と版 2 のボードは中身を書ける道が無かった
// ので、どのボードも今の検査で見る。
// 段L（TL-2）: スライドは `src/slides/rules.ts`（決まりの版 `SLIDES_RULES_TARGET`＝`deck`。欄は文書のタブなので、文書の検査を
// 口（`DocScanPort`）で呼び、その上に欄の狭めとスライドのマップの検査を足す）。TC-1 の間の空のスライドは書けなかったので、
// どのスライドも今の検査で見る。
// 段P（TP-2）: ページは `src/page/rules.ts`（決まりの版 `PAGE_RULES_TARGET`＝`source`。根 `source` の素の文字と、根 `page` の
// `format` の値だけ。保留を使わない）。
// 段S（TS-2）: シートは `src/sheet/rules.ts`（決まりの版は `@app/sheet` の `SHEET_RULES_TARGET`＝`room`。根 book・sheets・
// sheetsGone・crashMarks の入れ子の構造を、型の役割を根からたどって確かめ、値は `@app/sheet` の検査で見る）。TC-1 の間の空の
// シートは書けなかったので、どのシートも今の検査で見る。
// 段2a（T2a-2）: 文書は、形ごとに検査を分ける（決まりの版 `DOC_RULES`）。素の文字の形は段1の検査のまま。エディターの形は
// `src/doc/check/rules.ts`（項目ごとに場所と中身を確かめる。確かめられないものは保留にして、当てた後に確かめる）。

import { type ArtifactKind, DOC_RULES, DOC_TEXT_FIELD, type DocRulesVersion } from '@app/shared'
import type * as Y from 'yjs'
import { boardContentRules } from '../board/rules'
import { editorDocRules } from '../doc/check/rules'
import { sheetContentRules } from '../sheet/rules'
import { slidesContentRules } from '../slides/rules'
import { pageContentRules } from '../page/rules'
import type { RoomTx } from './store'

/** だれの更新か。`person` は人の接続から。`room` は部屋が作ったもの（エージェントの書き込み、手当て）。 */
export type UpdateSource = 'person' | 'room'

/**
 * 当てられるかを試した写し（probe。部屋の文書と同じ中身に、この更新を当てたもの）で、当てた後の形を確かめる（T3a-2。
 * ボードの要素の数）。決まりに合わなければ、断る決まりの名前を返す（部屋は写しを捨て、更新を断る）。写しは読むだけ。
 */
export type ProbeCheck = (probe: Y.Doc) => string | null

export type RulesVerdict =
  /** 通す。`writes` は、追記と同じ取引の中で書くもの（ブロックごとの番号など）。 */
  | { verdict: 'accept'; writes?: (tx: RoomTx) => void; probeCheck?: ProbeCheck }
  /** 断る。`rule` は、当たった決まりの短い名前（記録と知らせ用。本文は入れない）。 */
  | { verdict: 'reject'; rule: string }
  /** 保留。保存して当てる。`afterApply` が、当てた後に確かめる。 */
  | { verdict: 'hold'; rule: string; writes?: (tx: RoomTx) => void; probeCheck?: ProbeCheck }

export interface CheckInput {
  /** 受け取った更新そのもの（Yjs の update v1）。 */
  update: Uint8Array
  /** `Y.decodeUpdate(update)` の結果。形は読めている。 */
  decoded: ReturnType<typeof Y.decodeUpdate>
  /** 今の部屋の文書。**読むだけ**（ここで書き換えない）。 */
  doc: Y.Doc
  source: UpdateSource
  /** 人の更新を送った人の ID（TS-2。シートの「計算できない式」の印の `user` と照らす）。部屋が作る更新には無い。 */
  actor?: string | undefined
}

/** 保留のまま、まだ確かめが済んでいない更新。 */
export interface HeldUpdate {
  /** 追記した行の番号（y_log.seq）。 */
  seq: number
  /** 保留にした決まりの名前。 */
  rule: string
  /** 受け入れたときの改訂番号。 */
  rev: number
  /** 保留にした更新を送った人（利用者の ID。部屋が作った更新は 'room'）。T2a-2 から。 */
  by?: string
}

/**
 * 確かめが済んでいない保留の数の上限（部屋全体と、人ごと。T2a-2 のレビューの指摘）。既定の値（部屋の数字 tuning で変えられる）。
 * 越えた更新は、**捨てさせない**: 保存せず、その接続を 4500 で閉じる（画面は手元の編集を持ったまま、間を空けて
 * つなぎ直す）。確かめられないことを理由に、正しい人の文書を捨てさせないため（完了の条件 (1)）。
 */
export const MAX_HOLDS_PER_ROOM = 200
export const MAX_HOLDS_PER_USER = 20

export interface AfterApplyInput {
  /** 今、当てた更新。 */
  update: Uint8Array
  /** 当てた後の文書。**読むだけ。** 直すときは、更新を作って `updates` で返す。 */
  doc: Y.Doc
  source: UpdateSource
  /** 当てた後の改訂番号。 */
  rev: number
  seq: number
  /** まだ確かめが済んでいない保留（今の更新が保留なら、それも入っている）。 */
  held: readonly HeldUpdate[]
}

export interface AfterApplyResult {
  /**
   * 部屋が作る更新（文字を移す、ID の付け直し、危ないと分かった中身の打ち消し）。
   * **人の更新と同じ道（確かめる → 保存する → 当てる → 配る）を通る。**
   */
  updates?: Uint8Array[]
  /** 確かめが済んだ保留（`HeldUpdate.seq`）。 */
  resolved?: number[]
  /**
   * `updates` が、見える中身を変えない片づけだけ（ボードの重なりの古い方を消す。T3a-2b）。部屋は保存し、配り、通し番号も
   * 進めるが、**中身の変更としては数えない**（版の自動の写しのきっかけにしない。SPEC v06 3a 章 R16 の 3）。
   */
  tidy?: boolean
}

/** 種類ごとの検査と手当て。 */
export interface ContentRules {
  /** (1) 当てる前の検査。 */
  check(input: CheckInput): RulesVerdict
  /** (2) 当てた後の手当て。保留の確かめも、ここでする。 */
  afterApply?(input: AfterApplyInput): AfterApplyResult | undefined
}

// ---------------------------------------------------------------------------------------------
// 段1の検査
// ---------------------------------------------------------------------------------------------

// Yjs の中身の種類の番号（yjs の `content.getRef()`）。クラスの同一性に頼らない（同じ yjs が2つ入っても動く）。
const REF_DELETED = 1
const REF_STRING = 4

interface DecodedItem {
  content: { getRef(): number }
  parent: unknown
  parentSub: unknown
  origin: unknown
  rightOrigin: unknown
}

/** 中身を持つ構造（Item）か。中身を持たないもの（GC、Skip）は、何も足さない。 */
const isItem = (struct: unknown): struct is DecodedItem =>
  typeof struct === 'object' &&
  struct !== null &&
  'content' in struct &&
  typeof (struct as DecodedItem).content?.getRef === 'function'

/**
 * 段1の文書: 素の文字の欄（`DOC_TEXT_FIELD` の Y.Text）1つだけ。
 *
 * 更新の中の構造を、1つずつ確かめる:
 *   - 中身は、文字（ContentString）か、消えた印（ContentDeleted）だけ。書式・埋め込み・入れ子の型・
 *     JSON・バイナリー・任意の値・下位の文書は、断る。
 *   - 親を名指ししている構造は、根の `DOC_TEXT_FIELD` でなければ断る（ほかの名前の根、入れ子の型の中は、断る）。
 *   - 親を名指ししていない構造は、隣（origin）と同じ親に入る。部屋が受け入れた構造は、全部この決まりを
 *     通っているので、隣の親は `DOC_TEXT_FIELD` だけ。だから、当てる前に全部確かめられる（保留が要らない）。
 *   - キーつき（Y.Map の項目）は、断る。
 */
export const stage1DocRules: ContentRules = {
  check({ decoded }) {
    for (const struct of decoded.structs) {
      if (!isItem(struct)) continue
      const ref = struct.content.getRef()
      if (ref !== REF_STRING && ref !== REF_DELETED) return { verdict: 'reject', rule: 'doc.content-type' }
      if (struct.parentSub !== null && struct.parentSub !== undefined)
        return { verdict: 'reject', rule: 'doc.map-entry' }
      if (struct.parent === null || struct.parent === undefined) {
        if (struct.origin === null && struct.rightOrigin === null) return { verdict: 'reject', rule: 'doc.no-parent' }
        continue
      }
      if (typeof struct.parent !== 'string') return { verdict: 'reject', rule: 'doc.nested-parent' }
      if (struct.parent !== DOC_TEXT_FIELD) return { verdict: 'reject', rule: 'doc.unknown-root' }
    }
    return { verdict: 'accept' }
  },
}

/** 段1のボード: 空。どの書き込みも断る（記録として残す。段3a からは `boardContentRules`）。 */
export const stage1BoardRules: ContentRules = {
  check() {
    return { verdict: 'reject', rule: 'board.not-writable-yet' }
  },
}

/**
 * 種類はあるが、部屋の検査がまだ無い（TC-1。slides は TL-2、sheet は TS-2 で足した。今は使う種類が無い）: どの書き込みも断る。人の更新も、部屋が
 * 作る更新（エージェントの書き込み、復元、複製の始まり）も、同じ `#commit` を通るので、全部ここで止まる。
 */
export const notWritableYet: ContentRules = {
  check() {
    return { verdict: 'reject', rule: 'kind.not-writable-yet' }
  },
}

/** 知らない種類: 何も受けない。 */
const refuseAll: ContentRules = {
  check() {
    return { verdict: 'reject', rule: 'kind.unknown' }
  },
}

/**
 * 種類ごとの検査。段2a・3a は、ここに自分の検査を足す。ボードは段3a の検査（T3a-2）。
 * 文書は、形（決まりの版）で分ける: 1 = 段1の素の文字、2 = エディターの形（T2a-2）。
 */
export function rulesFor(kind: ArtifactKind | null, docRules: DocRulesVersion = DOC_RULES.plainText): ContentRules {
  switch (kind) {
    case 'doc':
      return docRules === DOC_RULES.editor ? editorDocRules : stage1DocRules
    case 'board':
      return boardContentRules
    case 'slides':
      return slidesContentRules
    case 'page':
      return pageContentRules
    case 'sheet':
      return sheetContentRules
    default:
      return refuseAll
  }
}
