# tokens（デザイントークン）

**このフォルダは T1-1 だけが触る**（SPEC 10.2）。変えたいときは、仕様設計に言う。

| ファイル          | 中身                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`      | 色・丸み・影・余白・書体・文字の大きさ。T0-6 の `t0-6/tokens.css` の写し（`tokens.json` から作られたもの。**手で直さない**）                |
| `tokens.json`     | 上の元。T0-6 の `t0-6/tokens.json` の写し                                                                                                   |
| `theme.ts`        | **見た目の切り替えは、ここの `DEFAULT_THEME` だけ**（A は `u-a`、B は `u-b`、C は `u-c`）。既定は C（本人が決めた。T1-12 で確定として反映） |
| `color-scheme.ts` | 明るい画面・暗い画面の切り替え（暗い画面は C だけにある）                                                                                   |
| `type-roles.ts`   | 文字の役割の名前（`text-ui`、`text-small` など）                                                                                            |

**今の運用**: T0-6 の元（`build/build.py`）はこのリポジトリに無い。足すときは `tokens.css` と `tokens.json` を手で同じ値にそろえ、`tokens.test.ts` で見張る（前例: TS-5 のシートの色、TI-3 の言語ごとの書体、2026-12-06 の種類の色 `--color-kind-*`）。

部品を書くときの決まり（`bun run lint:tokens` が見張る）:

- 色の値（`#fff`、`rgb(…)`、`bg-red-500`、`text-white`、CSS の色の名前 `red`・`white`）を書かない。`transparent`・`currentColor`・`inherit` はよい。`bg-background`、`text-muted-foreground` などの名前か、`bg-(--color-bg-sunken)` のようにトークンを引く。
- 丸みを px で書かない。`rounded-(--radius-card)` のように、部品の役割のトークンを引く。
- 書体の名前を書かない。`font-sans`、`font-display`、`font-mono` を使う。
- 文字の大きさを px や `text-sm` で書かない。`text-ui`、`text-small`、`text-caption` などの役割を使う。
- 影を値で書かない。`shadow-(--shadow-float)` のように引く。
- 余白と位置は、Tailwind の決まった刻み（`p-4` = 16px、`gap-2`、`top-1/2`）を使う。トークンの `--space-*` と同じ 4px 刻み。**角かっこの任意の値（`p-[13px]`、`gap-[0.3rem]`、`top-[7px]`）は書かない。** トークンを引く形（`p-(--space-4)`、`px-(--size-page-pad)`）はよい。
- **検査が見ない範囲**（段1の合意）: 余白は、Tailwind の角かっこの任意の値（`p-[13px]` の形）だけを見る。`style` に書いた余白（`padding: 13`、`margin: '7px'`）と、CSS に書いた余白（`padding: 13px`）は見ない。書かないのは決まりのままで、検査が止めないだけ。
- どうしても要る直書きは、その行か前の行に `lint-tokens-ignore: 理由` と書く。いまは0か所（幕の色は T1-12 で `--color-scrim` に置き換えた）。
- 窓の後ろを暗くする幕は `bg-(--color-scrim)`。
- リンクの既定は、まわりの文字の色を継ぐ。文章の中のリンクには `link`（`--color-link` の色と下線）を付ける。
- 書体のファイルは `packages/web/public/fonts/v1/`（`fonts.css` が読む。出典と許諾は NOTICE。替えるときは新しい版のフォルダにする決まり: `packages/web/FONTS.md`）。
