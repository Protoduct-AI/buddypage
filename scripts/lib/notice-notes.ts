// NOTICE の 3章の一覧（`bun run licenses --write` が束から作り直す）に、手で添える文（TO-2。SPEC v08 8.2）。
// 一覧そのものは NOTICE で直さない（作り直すと消える）。添える文は、ここに書く。

/** パッケージの名前 → 一覧の項目の下に足す行（字下げは付けない）。どの版・どの束でも付く。 */
export const PACKAGE_NOTES: Readonly<Record<string, readonly string[]>> = {
  '@xmldom/xmldom': ['(T2b-11: XML reader inside mammoth. Loaded only when a person imports a file.)'],
  'base64-js': ['(T2b-11: used by mammoth.)'],
  'dingbat-to-unicode': ['(T2b-11: used by mammoth.)'],
  docx: ['(T2b-10: Word export, built in the browser. Loaded only when a person exports.)'],
  fflate: ['(T2b-10: the zip of a Markdown export with images; also a dependency of docx.)'],
  jszip: ['(T2b-11: opens the Word file inside mammoth. Its prebuilt browser file embeds other code: 3.2.)'],
  // 線のアイコン（ボード）。束ねた一覧には lucide-react として出るが、形のデータは @app/board に写してある
  'lucide-react': [
    '(Board icons: the line data of 60 of its icons is copied into packages/board/src/icons.generated.ts',
    'and drawn as board lines, in the screen and in the main Worker. Icons that come from Feather are MIT,',
    'Copyright (c) 2013-present Cole Bemis; the licence texts are at the top of that file.)',
  ],
  lop: ['(T2b-11: used by mammoth.)'],
  mammoth: ['(T2b-11: Word import, run in the browser. Loaded only when a person imports a file.)'],
  option: ['(T2b-11: used by mammoth.)'],
  'pdfjs-dist': [
    '(TD-3: the PDF frame, content origin only. The cMap and wasm files it ships, their licences, the',
    'code its prebuilt files embed, and the standard fonts that are not served: 3.5.)',
  ],
  underscore: ['(T2b-11: used by mammoth.)'],
  xmlbuilder: ['(T2b-11: used by mammoth.)'],
}

/**
 * `名前@版` → 著作権の行の代わりに書く行。許諾文のファイルが無い・著作権の行が無いパッケージで、出どころを手で
 * 確かめたものだけ（版が変われば、ここに当たらないので、自動の行に戻る。そのとき確かめ直す）。
 */
export const COPYRIGHT_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  'pdfjs-dist@6.5.438': [
    'Copyright 2024 Mozilla Foundation (licence header of legacy/build/pdf.mjs; LICENSE has no copyright line)',
  ],
  'jszip@3.10.2': ['(c) 2009-2016 Stuart Knightley (header of dist/jszip.min.js; the package ships no licence file)'],
  '@ironcalc/wasm@0.9.1': [
    "Licence, copyright and IronCalc's own third-party notices: section 7.",
    'Calculation Worker: the JavaScript glue (wasm.js) is bundled unchanged inside a function, so',
    'that each call makes a fresh instance (packages/calc/scripts/build-core.ts).',
    "Web bundle (TS-4): the glue runs unchanged in the sheet screen's calculation Web Worker, and",
    'the wasm is served as a static file of the app. In both, the wasm binary is unchanged (same',
    'SHA-256 as section 7; checked by packages/calc/src/config.test.ts and',
    'packages/web/src/sheet/public-sheet.test.ts).',
  ],
}

/**
 * NOTICE に手で書いた「束の中のパッケージが、さらに中に持っているコード」の節（3.1〜3.5、7章）と、それを読んだ時の
 * 版。束の中の版がこれと違う（または、束から消えた）なら、`bun run licenses` が落ちる。節を読み直して、版を直す。
 */
export const HAND_CHECKED: Readonly<Record<string, { versions: readonly string[]; section: string }>> = {
  '@excalidraw/excalidraw': { versions: ['0.18.1'], section: '3.1 (code embedded by Excalidraw) and 5.4 (Assistant)' },
  jszip: { versions: ['3.10.2'], section: '3.2 (code embedded by JSZip)' },
  '@mermaid-js/parser': { versions: ['2.0.1'], section: '3.3 (code embedded by the Mermaid parser)' },
  cytoscape: { versions: ['3.35.0'], section: '3.3 (cytoscape)' },
  'd3-array': { versions: ['2.12.1', '3.2.5'], section: '3.3 (quickselect in d3-array) and 3.4' },
  dompurify: { versions: ['3.5.0'], section: '3.3 (dompurify)' },
  'pdfjs-dist': { versions: ['6.5.438'], section: '3.5 (files that pdf.js ships, served by the content origin)' },
  '@ironcalc/wasm': { versions: ['0.9.1'], section: '7 (IronCalc and its third-party notices)' },
}
