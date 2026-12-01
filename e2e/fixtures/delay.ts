// 遅れを足す中継（T3a-5b。SPEC v06 R18 の f）: 画面の中の WebSocket の部屋への通に、向きごとにばらばらの遅れ（既定 30〜250 ms）を
// 足す。向きごとの順は守る（本物の通信と同じ）。T3a-7 で、手元の部屋の前に置いた中継（Bun の別のサーバー）で見つけた行き違いを、
// いつものブラウザーのテストで起こすため。別のサーバーとポートを使わないよう、画面の側で WebSocket を包む（ページを読む前に入れる）。
// 部屋の中身の組み立て（fixtures/board.ts の watchBoard）は、Playwright が網の上で見た通を読むので、遅れの前の通を見る。
import type { BrowserContext } from '@playwright/test'

export interface Delay {
  min: number
  max: number
}
export const DEFAULT_DELAY: Delay = { min: 30, max: 250 }

/** 文脈の全部のページで、部屋（URL に `/room` を含む）の WebSocket の上りと下りに遅れを足す。 */
export async function addRoomDelay(context: BrowserContext, delay: Delay = DEFAULT_DELAY): Promise<void> {
  await context.addInitScript(
    ([min, max]) => {
      const Native = window.WebSocket
      const pick = () => min + Math.random() * (max - min)
      /**
       * 向きごとの1本の列: 通ごとに届く時刻を決め（前の通より早くしない）、列の頭から順に配る。タイマーを通ごとに置くと、
       * 同じ時刻の2つのタイマーが逆の順に起きることがあり、部屋が順の入れ替わった書き込みを断った（T3a-5b の調べ）。
       */
      const lane = () => {
        const queue: { at: number; run: () => void }[] = []
        let last = 0
        let timer: ReturnType<typeof setTimeout> | null = null
        const pump = () => {
          timer = null
          while (queue.length > 0 && queue[0]!.at <= Date.now()) queue.shift()!.run()
          if (queue.length > 0) timer = setTimeout(pump, Math.max(0, queue[0]!.at - Date.now()))
        }
        return (run: () => void) => {
          last = Math.max(Date.now() + pick(), last)
          queue.push({ at: last, run })
          if (timer === null) timer = setTimeout(pump, Math.max(0, queue[0]!.at - Date.now()))
        }
      }
      class Delayed extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (!String(url).includes('/room')) return
          const inbound = lane()
          const outbound = lane()
          let onmessage: ((ev: MessageEvent) => unknown) | null = null
          const listeners = new Set<EventListenerOrEventListenerObject>()
          const deliver = (ev: MessageEvent) => {
            const copy = new MessageEvent('message', { data: ev.data, origin: ev.origin })
            onmessage?.call(this, copy)
            for (const l of [...listeners]) typeof l === 'function' ? l.call(this, copy) : l.handleEvent(copy)
          }
          Native.prototype.addEventListener.call(this, 'message', (ev: Event) => {
            inbound(() => deliver(ev as MessageEvent))
          })
          Object.defineProperty(this, 'onmessage', {
            get: () => onmessage,
            set: (fn) => {
              onmessage = fn
            },
          })
          const add = Native.prototype.addEventListener
          const remove = Native.prototype.removeEventListener
          this.addEventListener = ((type: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
            if (type === 'message') listeners.add(l)
            else add.call(this, type, l, o as AddEventListenerOptions)
          }) as typeof this.addEventListener
          this.removeEventListener = ((type: string, l: EventListenerOrEventListenerObject, o?: unknown) => {
            if (type === 'message') listeners.delete(l)
            else remove.call(this, type, l, o as EventListenerOptions)
          }) as typeof this.removeEventListener
          const send = Native.prototype.send
          this.send = (data) => {
            outbound(() => {
              if (this.readyState === Native.OPEN) send.call(this, data)
            })
          }
        }
      }
      window.WebSocket = Delayed as typeof WebSocket
    },
    [delay.min, delay.max] as const,
  )
}
