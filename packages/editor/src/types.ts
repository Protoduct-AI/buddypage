// 文書の中身の、外に見せる形。エディターの部品の型ではなく、このパッケージの型（素の JSON）。
// だから @app/editor の外のコードは、エディターの部品に頼らない。

/** 文字の書式: 太字、斜体、取り消し線、コード、リンク。 */
export interface DocMark {
  type: string
  attrs?: Record<string, unknown>
}

/** 文書の1つの節（ブロック、リストの項目、表のセル、文字、改行）を素の JSON で。 */
export interface DocNode {
  type: string
  attrs?: Record<string, unknown>
  content?: DocNode[]
  /** 文字の節だけ。 */
  text?: string
  /** 文字の節だけ。 */
  marks?: DocMark[]
}

/** いちばん上の階のブロックの種類（エージェントと API が使う言葉）。 */
export type BlockKind =
  | 'paragraph'
  | 'heading'
  | 'bullet_list'
  | 'ordered_list'
  | 'checklist'
  | 'quote'
  | 'code'
  | 'table'
  | 'divider'
  | 'image'
  | 'callout'
  | 'gallery'
  | 'file'

/** ブロックの中の単位の種類（単位は自分の ID を持ち、指せる）。 */
export type UnitKind = 'list_item' | 'check_item' | 'table_cell' | 'table_header'
