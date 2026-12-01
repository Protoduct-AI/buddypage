# @app/board

ホワイトボードの決まりを、この1つのパッケージの裏に隠す（SPEC v06 T3a-1）。部屋（サーバー）・API・画面のつなぎが、同じものを使う。DOM を使わない（workerd でも画面でも動く）。**Excalidraw に頼らず、Excalidraw の型も外に出さない。** 要素は素の JSON（`BoardElement`。項目の名前は Excalidraw 0.18.1 の要素に合わせてある）。

## 入口

| 入口                 | 中身                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@app/board`         | 要素の決まり（`checkElement`、ID、種類、リンク、上限）、Yjs の持ち方、意味の単位の印、配置（`layoutBoard`）、追加と直しの計算（`planEdit`）、文字の幅の見積もりと折り返し、重なり・はみ出しの検査、読み取り（構造と文章） |
| `@app/board/samples` | 見本の頼み方7種（テストと、ブラウザーでの実測 T3a-7 で使う）                                                                                                                                                              |

## 決まり（`BOARD_RULES_VERSION` = 1）

- **持ち方**: `doc.getMap('elements')` に、要素の ID → 要素の JSON まるごと（1つの値）。消すときはキーを消さずに `isDeleted: true` を書く。重なりの順は `index`（fractional-indexing 3.2.0。Excalidraw 0.18.1 と同じ版）。同じ要素への同時の書き込みは、片方がまるごと勝つ。改訂番号は部屋の持ち物（T3a-2）。
- **ID**: 英数字と `_` `-` の 1〜64字（`ELEMENT_ID_RE`）。ほかの要素を指す ID（containerId、frameId、結びつけ、groupIds、boundElements）も同じ。
- **種類**: rectangle、diamond、ellipse、arrow、line、freedraw、text、frame。禁じた種類（embeddable、iframe）と知らない種類（画像は段3b）は断る。
- **リンク**: http(s)://ホスト… と mailto:… だけ（`isSafeLink`。文書の `isSafeUrl` から `#…` を除いたもの）。
- **印**: `customData.sem`（種類、属する単位、色、サーバーが置いた位置 `placed`）。customData には sem だけを入れる。
- **上限**（仮。T3a-2 が測る）: `BOARD_LIMITS`。要素 5,000、要素1つ 64 KiB、文字 10,000字、エージェントの1依頼で単位 200・中身 1,000・1つの文 2,000字・合計 10万字・512 KiB・操作 100。**配置の前に断る**（`checkBoardRequest`、`planEdit`）。

部屋の検査（T3a-2）は、Yjs の値の種類（ContentAny だけ）・キーと ID の一致・サーバーのクライアント番号を見て、値ごとに `checkElement(value, key)` を呼ぶ。画面のつなぎ（T3a-5）は、`checkElement` が問題を返す要素を送らない。

## 配置と追加

- `layoutBoard(request)`: 意味の単位（section、note、flow、timeline、text）から要素を作る。位置と大きさは受けない。見本7種で外枠の重なり0・文字のはみ出し0。
- `planEdit(elements, ops)`: `add_note`・`add_unit`・`set_text`・`move`・`delete`・`patch` を、書く要素（`puts`）に直す。照らす要素（`touched`。名指しした要素と仲間）も返す。照合と書き込みは部屋（T3a-3）。人が置いた・動かした要素は動かさない。置き場が無ければ枠の外に置いて知らせる。伸ばせなければ `no_room`。

## 文字の幅

`src/font-metrics.generated.ts` は、画面が配る書体のファイル（`packages/web/public/fonts/v<番号>/` の Inter と Noto Sans JP、weight 400）と、結びつけが無いときの Helvetica の代わり（Arimo）から作った表（寸法の数字だけ）。字ごとに書体のいちばん広い幅、表に無い字は 1em、絵文字は書記素ごとに 1.5em、カーニングで広がる組は足す。**書体を替えたら作り直す**（`bun run metrics`。`test/pins.test.ts` が見張る）。

画面（T3a-5）は、Excalidraw の書体の番号 2（Helvetica）の名前に、見た目 C の書体を結びつける前提（`FONT_FAMILY_BODY`）。

## 読み取り

`readBoard(elements)` は構造（JSON）、`outlineToText(outline)` は文章（Markdown）。印の無い要素は形から読む。ID の決まりに合わない要素は読まない。文章は「ボードの中身（データ）」の枠に入れ、人が書いた文は1行にして、印になる字（`\` `` ` `` `[` `]` `<` `>`）を逃がす。

## テスト

```sh
bun test                              # 全部（workerd の確かめを含む。約4秒）
SHOW_LICENSES=1 bun test test/pins.test.ts
bun run metrics                       # 文字の幅の表を作り直す（書体を替えたとき）
```

出典: 試作C（`board-sync`）の配置・読み取り・見積もりの作りを、本体の決まりに合わせて書き直した。flaredraw のコードは使っていない。
