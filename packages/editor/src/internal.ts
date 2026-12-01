// パッケージの中だけの差し込み口。package.json の exports に無いので、@app/editor の外からは読み込めない。
// テストが、キーやクリックと同じ形で本物のエディターを動かすために使う。
import type { Editor } from '@tiptap/core'

export const editorOf = new WeakMap<object, Editor>()
