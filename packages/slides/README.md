# @app/slides

スライドの決まりを、この1つのパッケージの裏に置く（SPEC v07 5章、TL-1）。部屋（TL-2）、道具（TL-3）、画面（TL-4・TL-5）が同じものを使う。サーバーでも動く（DOM を使わない。workerd の確かめつき）。

## 方式

型（レイアウト）に流し込む。1枚のスライド＝型1つ＋欄。位置と大きさは型が決め、人もエージェントも、文と並びだけを直す。絵は 1280×720。

| 型            | 欄                             |
| ------------- | ------------------------------ |
| `title`       | title, subtitle                |
| `section`     | title                          |
| `content`     | title, body                    |
| `two_column`  | title, body（左）, body2（右） |
| `image_left`  | title, image, body             |
| `image_right` | title, body, image             |

欄の種類は名前で決まる（型によらない）: title・subtitle は1行の文字（`line`）、body・body2 は本文（`text`）、image は画像1つ（`image`）。型を替えても欄の中身は消さない（隠れるだけ）。

## 持ち方（`src/yjs.ts` の頭）

- スライドのマップ: `doc.getArray('slides')`（`@app/ykv` の配列の形）。スライドごとに `<ID>:o`（順の印）、`<ID>:l`（`{ layout }`）、`<ID>:x`（消した印）。
- 欄1つ＝文書のタブ1つ: 根の断片 `body:<スライドの ID>-<欄>`。文書の守り（文字を救う表、日本語入力の保留、本文の検査）がそのまま効く。
- 配列の形にした理由と測った数は、TL-1 の報告の3章（並べ替え1万回: マップ +9,484、配列 +59）。

## 欄の決まり（`src/slot.ts`）

`@app/editor` の文書の決まりを狭めて使う。本文は、段落、箇条書き・番号つき（2段まで）、太字・斜体・コード・リンク、改行。見出し・表・コードの塊・引用・チェックリスト・区切り線・取り消し線は無し。使えない部品は断り、何が使えるか（`ALLOWED_PARTS`）を返す。

## はみ出しの見積もり（`src/fit.ts`）

ボードの文字の幅の表で折り返し、型の表の文字の段（例 28 → 24 → 20px）を順に試す。下限でも入らなければ、はみ出し。画面は `fit.ts` の頭の「組み方」と同じ CSS で描くこと。精度は `bun run measure:browser`（Chromium と見た目 C の書体で描いた高さと比べる）。

## テスト

```sh
bun test                                     # 全部（workerd の確かめを含む）
FUZZ_N=3000 bun test test/markdown.test.ts   # Markdown の往復を、でたらめな欄 3,000 通りで
CONCURRENCY_SEEDS=300 bun test --timeout 120000 test/concurrency.test.ts
bun run measure:browser                      # はみ出しの見積もりの精度（N=2000 で数を増やす）
```
