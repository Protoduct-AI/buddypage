# @app/editor

文書のエディターを、この1つのパッケージの裏に隠す（SPEC v05 T2a-1）。部屋（サーバー）と画面が、同じ文書の決まりを使う。外には Tiptap と ProseMirror の型を出さない。中身は、素の JSON（`DocNode`）、Markdown、Yjs で出し入れする。

## 入口

| 入口                  | 動く場所                                              | 中身                                                                                                                             |
| --------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `@app/editor`         | サーバー（workerd の部屋、API）と画面。DOM を使わない | 文書の決まり、ID、URL の決まり、Markdown の読み書き、Yjs の読み書き（`docModel`）、検査（`validateNodes`・`validateBody`）、タブ |
| `@app/editor/browser` | 画面だけ（DOM が要る）                                | `createDocEditor`（エディター本体と、道具の帯から呼ぶ操作）                                                                      |

## 文書の決まり（`SCHEMA_VERSION` = 2）

- ブロック: 段落、見出し（1〜6）、箇条書き、番号つき、チェックリスト、引用、コードブロック、表、区切り線、画像。
- 書式: 太字、斜体、取り消し線、コード、リンク。ほかに改行。
- 表のセルには段落だけ（リスト・コード・引用は入れない）。表の行には1つ以上のセル。
- 画像は、その文書の添付の ID（`attachment`）と代替の文字（`alt`）だけを持つ。外の URL は持たない（追跡の画像を防ぐ）。Markdown では `![代替](attachment:ID)`。入れる経路は T2a-7。
- 行の中のチップ（版2。T2b-7）: メンション（`mention`。人の ID `person` だけ。**名前は持たない**）と日付（`date`。`YYYY-MM-DD` の日だけ）。Markdown では `@[名前](person:ID)` と `@[2026-11-27](date:2026-11-27)`。読むときは ID と日付だけを見る。書くときの名前は、呼ぶ側が `serializeMarkdown(nodes, { personLabel })` で渡す（その文書を今見られる人の名前だけ）。部屋は形だけを確かめる（その人が見られるかは、経路と道具）。画面は `createDocEditor({ chips })` で名前を描き、`@` の候補（`mentionQuery`・`insertMention`・`insertDate`）を出す。スライドの欄は、チップを置かない。
- 入れない: 下線、そのほかの HTML。
- リンクの URL は http・https・mailto と `#…` だけ（`isSafeUrl`）。描くときの属性は `linkRenderAttrs` で決める: 外へのリンクは `target="_blank"` と `rel="noopener noreferrer nofollow ugc"`、`#…` は同じタブ。文書の中の rel・target・class の値は使わない。
- ID: ブロック、リストの項目、表のセルに1つずつ（入れ子の段落と表の行にも付く）。10文字。文書の全部のタブを通して重ならない（`scanIds` で確かめる。直すのは部屋）。
- 入れ子の深さは 32 まで。

## Markdown

- 読み: `parseMarkdown`。書き: `serializeMarkdown`。ID つき: `toMarkedMarkdown`（ブロックの前の行に `<!-- b:ID -->`）と `splitMarked`。
- 書けない書式の扱いは `src/markdown.ts` の頭の説明と `test/markdown-policy.test.ts`。失うものは `markdownLosses(block)` が答える。
- @tiptap/markdown は使わない（理由は結果の文書 3章）。

## 版

Tiptap 3.35.0、@tiptap/y-tiptap 3.3.1、prosemirror-view 1.43.1、prosemirror-model 1.25.13、yjs 13.6.33 に固定（`test/pins.test.ts`）。T2a-5 の日本語入力の守りは、y-tiptap と prosemirror-view の中の作りに頼る。上げるときは、その試しと一緒に。有料（Pro）の拡張は使わない。

## テスト

```sh
bun test                                         # 全部（workerd の確かめを含む。約2秒）
FUZZ_N=3000 bun test test/markdown-policy.test.ts  # Markdown の往復を、でたらめな文書 3,000 通りで
SHOW_LICENSES=1 bun test test/pins.test.ts        # 依存のライセンスの一覧を出す
```
