# 書体のファイル（自分の所から配る。置き場は `public/fonts/`）

出典と許諾は、リポジトリの根の NOTICE の「5. Fonts」と、各書体のフォルダの OFL.txt（書体と一緒に配る）。`bun run licenses` が、画面の出力の書体のファイルが NOTICE の 5章の書体だけで、各フォルダに OFL.txt があり、NOTICE に OFL の全文があることを確かめる。

## 版のフォルダの決まり（長く効くキャッシュのため）

- 書体のファイル名には中身のハッシュが無い。そのかわり、**全部を版のフォルダ `v<番号>/` の下に置く**
  （今は `v1/`）。`fonts.css` も同じフォルダに置き、中の `url(...)` はフォルダからの相対の道で書く。
- 静的ファイルの `_headers`（`packages/shared/src/security-headers.ts` の `buildHeadersFile`）は、`/fonts/*` に
  `Cache-Control: public, max-age=31536000, immutable` を付ける。ブラウザーと中継は、1年のあいだ取り直さない。
- **書体を足す・替える・消すときは、同じフォルダの中身を書き換えない。** 新しい番号のフォルダ（例 `v2/`）を作って
  全部をそこへ置き、`packages/web/index.html` の `fonts.css` と先読み（preload）の道を新しいフォルダに替え、
  古いフォルダは消す。同じ道で中身を替えると、前の中身を覚えた人には1年届かない。
- フォルダは1つだけにする（`src/fonts.test.ts` が、この形と index.html の道を見張る）。
- この説明は `public/` の外に置く（`public/` の下は全部、そのまま配られる。TO-2 の G6）。OFL.txt は書体と一緒に配る。
