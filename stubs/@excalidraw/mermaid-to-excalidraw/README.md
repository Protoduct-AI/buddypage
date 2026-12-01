# @excalidraw/mermaid-to-excalidraw の代わりの空パッケージ

ボードの描く部品 `@excalidraw/excalidraw`（0.18.1）は、Mermaid の文から図を作る部品 `@excalidraw/mermaid-to-excalidraw` を、
「Mermaid から作る」のダイアログと、Mermaid の文を貼ったときに読み込む（`await import(…)`）。その部品は Mermaid 本体と、
その多くの依存（d3、cytoscape、katex など。ライセンスの欄が無いもの `khroma` も含む）を連れてくる。

Mermaid の取り込みは段3b（SPEC v06 2.4: 段3a は「束には空の部品を入れる」）なので、ルートの `package.json` の `overrides` で、
この空パッケージに差し替え、Mermaid とその依存を入れないようにしている。

- 中身は例外を投げる関数1つ（当社が書いたもの）。Excalidraw は、この失敗を受けて、貼った文をふつうの文字として扱う
  （ダイアログは「使えない」と出す）。
- 段3b で Mermaid を入れるときは、この差し替えを外し、本物の部品と依存の版とライセンスを確かめる（`bun run licenses`）。
- 確かめ方: `bun run licenses`（束と、入っているパッケージの両方を調べる。この差し替えが効いていないと止まる）。
