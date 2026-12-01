// 日本語入力の守り（SPEC v05 の条件 b。T2a-0 の 2.2 の試作の守りを、穴を塞いで書き直したもの）。
//
// y-tiptap は、部屋から更新が届くと、変換中かどうかを見ずに ProseMirror の文書を差し替える。変換中の文字の入れ物が
// 作り直され、読みの字が残る・確定した語が次の段落へ行く・消える（T2a-0 で 18回中18回）。だから、変換中に届いた
// 更新は、文書に当てる前（通信の受け口。lib/room-provider.ts の IncomingGate）でためて、確定の後に当てる。
// 別の Y.Doc に中継してためるやり方は採らない（確定した語を、もう消えた段落の中に写すと、部屋に文字が届かない）。
//
// 試作の穴と、塞ぎ方:
// - 変換中にフォーカスを外す・タブを切り替える（compositionend が来ないことがある。Safari など）→ blur と
//   visibilitychange でも当てる。その後は、次の compositionstart まで、ためない（ProseMirror の「変換中」が
//   残ったままでも、画面を古いまま止めない）。
// - 変換を取り消す（Esc。compositionend が空の文字で来る）→ ふつうの終わりと同じに当てる。
// - 終わりの知らせが来ないまま「変換中」が解けた（ProseMirror が自分で変換を終えた: クリック、右クリックの
//   メニューなど）→ 次の取引で「変換中でない」と分かったら当てる。
// - ためる長さ（`maxHoldMs`）と数・大きさ（room-provider の HELD_MAX_*）に上限。越えたら、変換中でも当てる。
// - 変換中のつなぎ直し: 差分（step 2）もためる（room-provider）。
// 守りの間、変換中の人には、ほかの人とエージェントの変更が見えない（確定までの数秒。SPEC v05 5章の分かっている動き）。
//
// 守りは ProseMirror の中の作り（view.composing と DOM の見張り）に頼る。@tiptap/y-tiptap と prosemirror-view の版は
// packages/editor/package.json で固定している。**上げるたびに、e2e/doc-ime.spec.ts を回す。**
import type { DocEditor } from '@app/editor/browser'
import type { IncomingGate } from '@/lib/room-provider'

export interface GateTarget {
  setGate(gate: IncomingGate | null): void
  release(): void
  readonly heldCount: number
}

export interface GuardOptions {
  /** 変換の終わりの後、ProseMirror が確定した文字を文書に入れ終わるのを待つ時間。 */
  settleMs?: number
  /** ためておく長さの上限。越えたら、変換中でも当てる。 */
  maxHoldMs?: number
}

export const GUARD_DEFAULTS = { settleMs: 40, maxHoldMs: 5000 } as const

/** エディターと部屋の受け口をつなぐ。外すと、ためた分を当てて口を外す。 */
export function guardComposition(editor: DocEditor, room: GateTarget, options: GuardOptions = {}): () => void {
  const settleMs = options.settleMs ?? GUARD_DEFAULTS.settleMs
  const maxHoldMs = options.maxHoldMs ?? GUARD_DEFAULTS.maxHoldMs
  /** 変換が本当に続いているかが分からなくなった（フォーカスを外した・時間切れ）。次の compositionstart まで、ためない。 */
  let stale = false
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const clearHold = () => {
    if (holdTimer !== undefined) clearTimeout(holdTimer)
    holdTimer = undefined
  }

  /** ためた分を当てる（先に、ブラウザーが書き換えたままの変換の結果を読ませる）。 */
  const flush = () => {
    clearHold()
    if (closed) return
    editor.flushInput()
    room.release()
  }

  /** 変換の終わりの後: ProseMirror が確定を読み終えるのを待ってから当てる。まだ変換中なら、待ち直す。 */
  const settle = (force: boolean) => {
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = undefined
      if (closed || room.heldCount === 0) return
      if (editor.isComposing() && !force && !stale) return // 次の変換が始まった: その終わりを待つ。
      flush()
    }, settleMs)
  }

  const gate: IncomingGate = {
    holding: () => !stale && editor.isComposing(),
    // 当てる前に、ブラウザーが変えたままの入力と選択を読ませる（読む前に相手の変更で描き直されると、Home などで
    // 動かしたカーソルが元に戻る）。変換中は読まない（flushInput が見る）。
    beforeApply: () => editor.flushInput(),
    held: () => {
      clearHold()
      holdTimer = setTimeout(() => {
        holdTimer = undefined
        stale = true
        flush()
      }, maxHoldMs)
    },
  }

  const offs = [
    editor.on('compositionstart', () => {
      stale = false
    }),
    editor.on('compositionend', () => settle(false)),
    // スライドの欄（narrow）: 確定の後に「戻すか」を見る直前。ためた分を、ここで当てる（見た後に当たると、相手の更新を
    // 知らずに戻すかを決める。コードレビュー TF-3 の2往復め）。変換中なら当てない（見る側も、変換中は見ない）。
    editor.on('beforeInputCheck', () => {
      if (room.heldCount > 0 && !editor.isComposing()) flush()
    }),
    editor.on('blur', () => {
      stale = true
      settle(true)
    }),
    // 取引のたびに: ためた分があり、もう変換中でないなら当てる（終わりの知らせが来なかったとき）。
    editor.on('change', () => {
      if (room.heldCount > 0 && !editor.isComposing() && settleTimer === undefined) settle(false)
    }),
  ]
  const onVisibility = () => {
    if (document.visibilityState !== 'hidden') return
    stale = true
    settle(true)
  }
  document.addEventListener('visibilitychange', onVisibility)
  room.setGate(gate)

  return () => {
    closed = true
    for (const off of offs) off()
    document.removeEventListener('visibilitychange', onVisibility)
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    clearHold()
    room.setGate(null)
  }
}
