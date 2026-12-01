# sharp の代わりの空パッケージ

`wrangler`（開発用の道具）→ `miniflare` → `sharp` → `@img/sharp-libvips-*`（ビルド済みの libvips。**LGPL-3.0-or-later**）という依存がある。
このリポジトリの決まり（GPL・AGPL・LGPL・MPL・独自ライセンスのものは入れない。SPEC 8.3）に合わせて、ルートの `package.json` の `overrides` で `sharp` をこの空パッケージに差し替え、libvips を入れないようにしている。

- miniflare が `sharp` を読むのは、画像の変換（Images のバインディング）を手元でまねるときだけ（`await import("sharp")`）。本製品は使わない。
- `sharp` 本体は Apache-2.0。LGPL なのは同梱される libvips のバイナリだけ。
- この空パッケージは当社が書いたもの（中身は例外を投げる関数1つ）。
- 確かめ方: `bun run licenses`（束と、入っているパッケージの両方を調べる）。
