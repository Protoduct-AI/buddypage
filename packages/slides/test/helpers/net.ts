// テストの道具: 何人かの Y.Doc と、更新を好きな順・好きな時に届ける網（同時の場面を作る）。
import * as Y from 'yjs'

export interface Peer {
  doc: Y.Doc
  /** まだ届けていない、ほかの人からの更新。 */
  inbox: Uint8Array[]
}

export class Net {
  readonly peers: Peer[]
  constructor(n: number) {
    this.peers = Array.from({ length: n }, (_, i) => {
      const doc = new Y.Doc()
      doc.clientID = 1000 + i
      return { doc, inbox: [] }
    })
    for (const p of this.peers) {
      p.doc.on('update', (u: Uint8Array, origin: unknown) => {
        if (origin === 'net') return
        for (const q of this.peers) if (q !== p) q.inbox.push(u)
      })
    }
  }

  /** 1人に、溜まった更新を k 個だけ（順をまぜて）届ける。 */
  deliver(i: number, k: number, r: () => number): void {
    const p = this.peers[i]!
    for (let n = 0; n < k && p.inbox.length; n++) {
      const j = Math.floor(r() * p.inbox.length)
      const [u] = p.inbox.splice(j, 1)
      Y.applyUpdate(p.doc, u!, 'net')
    }
  }

  /** 全部を届ける。 */
  flush(): void {
    for (const p of this.peers) {
      while (p.inbox.length) Y.applyUpdate(p.doc, p.inbox.shift()!, 'net')
    }
  }
}
