// 消されたスライドに打っていた文を、本人に見せる（TL-4。SPEC v07 5.5 の「作業に足すこと」の TL-4、L8 (3)）。
//
// ほかの人がスライドを消すと、そのスライドの欄は空になり、同時に打っていた人の文は戻らない（消すほうが勝つ。5.2）。部屋は、
// 消したスライドの欄への書き込みを断らずに受け、次の掃除で消す（L8 (3)）。だから、接続は止まらず、部屋に断られたときの
// 知らせ（room-provider の onDiscard）は来ない。代わりに、画面がここで見つけて、文書と同じ形（読むだけの欄と「写す」）で見せる。
//
// 見張るのは、この画面で打ったことのあるスライドだけ（`touch`）。自分の取引の後に、そのスライドの欄に残っている**自分が
// 打った文字**（自分の接続の項目で、消えていないもの）を写しておき、ほかの人から届く取引を当てた後にそのスライドが消えて
// いたら知らせる。
// 切れていた間に消され、つなぎ直して消したことが届いたときも、同じに見つかる（手元の文書に、自分の文字が残っているため）。
import { readSlides, SLOT_NAMES, slidesKv, slotRootName } from '@app/slides'
import * as Y from 'yjs'

export interface LostText {
  slideId: string
  /** 消される前の並びの番号（1から）。 */
  number: number
  text: string
}

/** 型の中の、自分（`me`）が打った、消えていない文字。ブロックの間は改行。 */
function mineIn(type: Y.AbstractType<unknown>, me: number, out: string[]) {
  let item = type._start
  while (item) {
    if (!item.deleted) {
      const c = item.content
      if (c instanceof Y.ContentString) {
        if (item.id.client === me) out.push(c.str)
      } else if (c instanceof Y.ContentType) {
        mineIn(c.type as Y.AbstractType<unknown>, me, out)
        if (c.type instanceof Y.XmlElement) out.push('\n')
      }
    }
    item = item.right
  }
}

/** スライドの欄（隠れた欄も）に残っている、自分が打った文字。 */
export function myTextOn(doc: Y.Doc, slideId: string): string {
  const out: string[] = []
  for (const slot of SLOT_NAMES) {
    const name = slotRootName(slideId, slot)
    if (!doc.share.has(name)) continue
    const parts: string[] = []
    mineIn(doc.getXmlFragment(name) as unknown as Y.AbstractType<unknown>, doc.clientID, parts)
    const text = parts
      .join('')
      .replace(/\n{2,}/g, '\n')
      .trim()
    if (text) out.push(text)
  }
  return out.join('\n')
}

export interface LostWatch {
  /** このスライドで打ち始めた（見張りに入れる）。 */
  touch(slideId: string): void
  stop(): void
}

/**
 * 見張りを始める。消されたスライドに自分の文字があったら `onLost` を呼ぶ。
 *
 * 重さ（コードレビュー TL-4 の2往復めの軽）: 自分の文字が変わるのは、自分の取引の時だけ。だから、自分の文字の写しは、自分の取引の
 * 後に、いま打っているスライド（最後に `touch` したもの）の分だけ取り直す。相手から届く取引では、写しを取らず、当てた後に
 * 「触ったスライドが消えたか」だけを見る（並びを1回読む）。相手が自分の字を消した後は、写しが少し多いまま（打った文を
 * 多めに見せる側に倒れる）。
 */
export function watchLostText(doc: Y.Doc, onLost: (lost: LostText) => void): LostWatch {
  /** 触ったスライド → 自分の文字の写しと、並びの番号。 */
  const touched = new Map<string, { text: string; number: number }>()
  let current: string | null = null

  const snap = (id: string) => {
    const number = readSlides(doc).find((s) => s.id === id)?.number
    if (number === undefined) return
    touched.set(id, { text: myTextOn(doc, id), number })
  }

  const onAfter = (tr: Y.Transaction) => {
    if (touched.size === 0) return
    const alive = new Set(readSlides(doc).map((s) => s.id))
    if (tr.local) {
      // 自分で消したスライドは、知らせずに見張りから外す。
      for (const id of [...touched.keys()]) if (!alive.has(id)) touched.delete(id)
      if (current && touched.has(current)) snap(current)
      return
    }
    for (const [id, { text, number }] of [...touched]) {
      if (alive.has(id)) continue
      touched.delete(id)
      if (current === id) current = null
      if (text) onLost({ slideId: id, number, text })
    }
  }
  // スライドの並び（`@app/ykv`）は、自分の読み口を `afterTransaction` で更新する。こちらの見張りより先に作っておき、先に
  // 更新させる（後に作ると、当てた後の見張りが、古い並びを読む）。
  slidesKv(doc)
  doc.on('afterTransaction', onAfter)
  return {
    touch(slideId) {
      current = slideId
      snap(slideId)
    },
    stop() {
      doc.off('afterTransaction', onAfter)
    },
  }
}
