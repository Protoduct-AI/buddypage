// 書き出しのテスト用の見本の文書（全部の部品入り）と、小さな画像（テストだけ。本体からは読み込まない）。
// 登場人物は、だれでもない名前（実在の人の名前を使わない）。
import { addTab, docModel, parseMarkdown, setTitle, tabBody } from '@app/editor'
import * as Y from 'yjs'

export const IMG_PNG = 'a'.repeat(32)
export const IMG_JPG = 'b'.repeat(32)
export const IMG_SVG = 'c'.repeat(32)
export const IMG_WEBP = 'd'.repeat(32)
export const PERSON_SEEN = 'p-seen'
export const PERSON_HIDDEN = 'p-hidden-0042'
export const SEEN_NAME = '森野 つばさ'
export const HIDDEN_NAME = '外 れた人'

export const SAMPLE_TITLE = '見本: 四半期の振り返り <script>alert(1)</script>'

export const TAB1_MD = `# 見出し 1
## 見出し 2
### 見出し 3

ふつうの段落。**太字**、*斜体*、~~取り消し~~、\`コード\`、[リンク](https://example.com/a?b=1)、[文書の中](#top)。
改行の前\\
改行の後。

担当: @[だれか](person:${PERSON_SEEN})、相談: @[だれか](person:${PERSON_HIDDEN})、期日: @[2026-12-01](date:2026-12-01)

- 箇条 1
  - 入れ子 1-1
    - 入れ子 1-1-1
- 箇条 2

3. 三から始まる番号
4. 次の番号
   1. 入れ子の番号

- [ ] まだのこと
- [x] 終わったこと

> 引用の段落。
>
> > 入れ子の引用。

\`\`\`ts
const answer = 42
console.log('<b>not html</b>')
\`\`\`

---

| 項目 | 数 | 備考 |
| :-- | --: | :-: |
| りんご | 3 | **赤** |
| みかん | 12 | @[だれか](person:${PERSON_SEEN}) |

![PNG の画像](attachment:${IMG_PNG})

![JPEG の画像](attachment:${IMG_JPG})

![SVG は入れない](attachment:${IMG_SVG})

![WebP の画像](attachment:${IMG_WEBP})
`

export const TAB2_MD = `## 二つめのタブ

二つめのタブの本文。<script>alert(2)</script> は文字のまま。
`

/** 見本の文書（タブ2つ）。 */
export function sampleDoc(): Y.Doc {
  const doc = new Y.Doc()
  setTitle(doc, SAMPLE_TITLE)
  const t1 = addTab(doc, '本編', 'tab1')
  const t2 = addTab(doc, '', 'tab2')
  docModel.insert(tabBody(doc, t1), 0, docModel.parseMarkdown(TAB1_MD))
  docModel.insert(tabBody(doc, t2), 0, parseMarkdown(TAB2_MD))
  return doc
}

/** 4×3 の PNG（赤）。 */
export const PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGO4Y2MDRww4OQA+fg/xzylWHQAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
)

/** 2×2 の JPEG の頭（SOF0 まで。中身の絵は描けないが、種類と大きさは読める）。 */
export const JPG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x05, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11,
  0x01, 0xff, 0xd9,
])

export const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')
export const WEBP_BYTES = new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WEBPVP8 fake')

/** 名前と画像の API の代わり。呼ばれた道を残す。 */
export function fakeApi(
  options: {
    people?: { id: string; name: string | null }[]
    images?: Record<string, Uint8Array>
    peopleStatus?: number
  } = {},
) {
  const calls: string[] = []
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/people?')) {
      if (options.peopleStatus && options.peopleStatus !== 200)
        return new Response('{}', { status: options.peopleStatus })
      return Response.json({ people: options.people ?? [{ id: PERSON_SEEN, name: SEEN_NAME }] })
    }
    const m = /\/attachments\/([0-9a-f]{32})$/.exec(url)
    const bytes = m ? (options.images ?? defaultImages())[m[1]!] : undefined
    if (!bytes) return new Response('no', { status: 404 })
    return new Response(bytes as BodyInit, { status: 200 })
  }) as typeof fetch
  return { fetcher, calls }
}

function defaultImages(): Record<string, Uint8Array> {
  return { [IMG_PNG]: PNG_BYTES, [IMG_JPG]: JPG_BYTES, [IMG_SVG]: SVG_BYTES, [IMG_WEBP]: WEBP_BYTES }
}
