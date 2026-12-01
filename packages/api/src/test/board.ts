// ボードのテストの道具（テストだけが読む）。決まりに合う要素と、手で組み立てた Yjs の更新（ふつうの画面では作れない形）。

import type { BoardElement } from '@app/board'
import * as encoding from 'lib0/encoding'

let seq = 0

/** 決まりに合う四角の要素（最低限の項目）。 */
export function el(id: string, extra: Partial<BoardElement> = {}): BoardElement {
  seq++
  return {
    id,
    type: 'rectangle',
    x: 10 * seq,
    y: 20,
    width: 100,
    height: 60,
    angle: 0,
    index: `a${seq.toString(36).padStart(4, '0')}`,
    isDeleted: false,
    version: 1,
    versionNonce: 1000 + seq,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    boundElements: null,
    link: null,
    ...extra,
  }
}

/** 手で組み立てる項目。`ref` は Yjs の中身の種類の番号。`write` が中身を書く。 */
export interface CraftItem {
  ref: number
  origin?: { client: number; clock: number }
  rightOrigin?: { client: number; clock: number }
  /** 根の名前（隣が無いときだけ書く）。 */
  root?: string
  /** 入れ子の親（項目の番号。隣が無いときだけ書く）。 */
  parentId?: { client: number; clock: number }
  /** マップのキー（隣が無いときだけ書く）。 */
  key?: string
  /** 中身の長さ（番号をいくつ使うか）。 */
  length: number
  write(enc: encoding.Encoder): void
}

/**
 * Yjs の update v1 を手で書く（1人の利用者の、続いた番号の項目）。消す印は `ds`（利用者 → [番号, 長さ]）。
 * Yjs の Item.write / UpdateEncoderV1 と同じ形（yjs 13.6.33）。
 */
export function craft(
  client: number,
  clock: number,
  items: CraftItem[],
  ds: Map<number, [number, number][]> = new Map(),
): Uint8Array {
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, items.length > 0 ? 1 : 0)
  if (items.length > 0) {
    encoding.writeVarUint(enc, items.length)
    encoding.writeVarUint(enc, client)
    encoding.writeVarUint(enc, clock)
    for (const it of items) {
      const info =
        (it.ref & 0b11111) | (it.origin ? 0x80 : 0) | (it.rightOrigin ? 0x40 : 0) | (it.key !== undefined ? 0x20 : 0)
      encoding.writeUint8(enc, info)
      if (it.origin) {
        encoding.writeVarUint(enc, it.origin.client)
        encoding.writeVarUint(enc, it.origin.clock)
      }
      if (it.rightOrigin) {
        encoding.writeVarUint(enc, it.rightOrigin.client)
        encoding.writeVarUint(enc, it.rightOrigin.clock)
      }
      if (!it.origin && !it.rightOrigin) {
        if (it.parentId) {
          encoding.writeVarUint(enc, 0)
          encoding.writeVarUint(enc, it.parentId.client)
          encoding.writeVarUint(enc, it.parentId.clock)
        } else {
          encoding.writeVarUint(enc, 1)
          encoding.writeVarString(enc, it.root ?? 'elements')
        }
        if (it.key !== undefined) encoding.writeVarString(enc, it.key)
      }
      it.write(enc)
    }
  }
  encoding.writeVarUint(enc, ds.size)
  for (const [c, ranges] of ds) {
    encoding.writeVarUint(enc, c)
    encoding.writeVarUint(enc, ranges.length)
    for (const [k, len] of ranges) {
      encoding.writeVarUint(enc, k)
      encoding.writeVarUint(enc, len)
    }
  }
  return encoding.toUint8Array(enc)
}

/** ふつうの値（ContentAny）。並びに2つ以上入れることもできる（ふつうの画面は1つ）。 */
export function anyItem(values: unknown[], o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 8,
    length: values.length,
    write(enc) {
      encoding.writeVarUint(enc, values.length)
      for (const v of values) encoding.writeAny(enc, v as never)
    },
    ...o,
  }
}

/** 古い形の値（ContentJSON）。今の Yjs の API では作れない。 */
export function jsonItem(values: unknown[], o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 2,
    length: values.length,
    write(enc) {
      encoding.writeVarUint(enc, values.length)
      for (const v of values) encoding.writeVarString(enc, JSON.stringify(v))
    },
    ...o,
  }
}

/** 埋め込み（ContentEmbed）。 */
export function embedItem(value: unknown, o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 5,
    length: 1,
    write(enc) {
      encoding.writeVarString(enc, JSON.stringify(value))
    },
    ...o,
  }
}

/** 文字（ContentString）。 */
export function stringItem(text: string, o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 4,
    length: text.length,
    write(enc) {
      encoding.writeVarString(enc, text)
    },
    ...o,
  }
}

/** 消した印（ContentDeleted）。 */
export function deletedItem(len: number, o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 1,
    length: len,
    write(enc) {
      encoding.writeVarUint(enc, len)
    },
    ...o,
  }
}

/** 入れ子の型（ContentType。1 = Y.Map）。 */
export function mapTypeItem(o: Partial<CraftItem> = {}): CraftItem {
  return {
    ref: 7,
    length: 1,
    write(enc) {
      encoding.writeVarUint(enc, 1)
    },
    ...o,
  }
}

/** 危ない要素の例（禁じた種類と、javascript: のリンク）。 */
export const EVIL = {
  embeddable: (id: string) => el(id, { type: 'embeddable', link: 'https://example.com/' } as Partial<BoardElement>),
  iframe: (id: string) => el(id, { type: 'iframe' } as Partial<BoardElement>),
  jsLink: (id: string) => el(id, { link: 'javascript:alert(1)' }),
  dataLink: (id: string) => el(id, { link: 'data:text/html,<script>alert(1)</script>' }),
  tabbedJs: (id: string) => el(id, { link: 'java\tscript:alert(1)' }),
}

/**
 * 利用者を1人ずつ替えた、消した印（ContentDeleted）の項目の鎖（update v1）。最初の項目は根 `root` の並びの先頭、次からは前の
 * 項目の終わりを左の隣にする。消した印は長さを自由に名乗れ、Yjs は当てるときにその長さを消す印に足す（T3a-2b レビュー1回目の形）。
 */
export function deletedChain(root: string, firstClient: number, clients: number, len: number): Uint8Array {
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, clients)
  for (let i = 0; i < clients; i++) {
    encoding.writeVarUint(enc, 1)
    encoding.writeVarUint(enc, firstClient + i)
    encoding.writeVarUint(enc, 0)
    encoding.writeUint8(enc, 1 | (i > 0 ? 0x80 : 0))
    if (i > 0) {
      encoding.writeVarUint(enc, firstClient + i - 1)
      encoding.writeVarUint(enc, len - 1)
    } else {
      encoding.writeVarUint(enc, 1)
      encoding.writeVarString(enc, root)
    }
    encoding.writeVarUint(enc, len)
  }
  encoding.writeVarUint(enc, 0)
  return encoding.toUint8Array(enc)
}
