// 文書の中身: エディター（@app/editor の裏の Tiptap）を、部屋の文書（Y.Doc）の最初のタブにつなぐ（T2a-5）。
//
// - 直接打てる。打った分は Yjs の更新として部屋へ送られ（保存は部屋）、全員にすぐ出る。
// - ほかの人とエージェントのカーソルと選んだ範囲は、名前の札つきで出す。名前は部屋が入れた `user.name` だけ。
// - 閲覧・コメントの人（`canType` が false）は読むだけ（エディターの操作も文書を変えない）。
// - 日本語入力の守り（ime-guard.ts。部屋の受け口でためる）。
// - 大きい文書（SPEC v05 の条件 d）: 2 MiB か 5,000 ブロックを超えると、読むだけで開き、「編集する」を押してから編集する。
//   見えていないブロックの配置は CSS で省く（editor.css）。作るのは描いた後（読み込み中を先に出す）。
// - 入れ子の深さ（32）を超える編集は、エディターが通さない（@app/editor）。
import { isCalloutKind, listTabs, tabBody, tabsArray } from '@app/editor'
import { type CaretPeer, createDocEditor, type DocEditor } from '@app/editor/browser'
import { LIMITS } from '@app/shared'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commentStore } from '@/comments/store'
import { t } from '@/i18n'
import { usePreferences } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { useColorScheme } from '@/tokens/color-scheme'
import './editor.css'
import { diagramOptions } from './diagram/render'
import { CommentMargin } from './comment-margin'
import { CommentMarks } from './comment-marks'
import type { CommentPlacement } from './page-layout'
import { type GateTarget, guardComposition } from './ime-guard'
import { safeName } from './presence'
import { RoomLoading } from './room-notice'
import { formatBytes } from './text-binding'
import { AGENT_TONE, toneOf } from './tones'
import {
  IMAGE_ACCEPT,
  ImageUploadError,
  altFromName,
  attachmentUrl,
  checkImageFile,
  imageProblemText,
  ImageRemoveError,
  removeJustUploaded,
  removeProblemText,
  uploadImage,
} from './images'
import { ImageList } from './image-list'
import { DocTools } from './toolbar'
import { LinkTap } from './toolbar/link-tap'
import { DocMentionPicker, NAMES_REFRESH_MS, useChipNames } from './chips'

/** テストが、画面のエディターを受け取る口（本体では何もしない）。 */
export const EditorProbeContext = createContext<(editor: DocEditor | null) => void>(() => {})

/** 1回に入れてよい文字のバイト数（1通の上限から、更新の形の分を引いた目安。段1の欄と同じ）。 */
export const MAX_CHANGE_BYTES = Math.floor(LIMITS.messageBytes * 0.9)

/** チェックリストの箱の読み上げの名前（「未完了: 牛乳を買う」）。 */
export const checkboxLabel = (text: string, checked: boolean) =>
  t(checked ? 'doc.checkbox.done' : 'doc.checkbox.open', { text: text.trim() || t('doc.checkbox.empty') })

/** 上げた直後の「取り消す」を出しておく時間（T2b-5）。 */
export const UNDO_TOAST_MS = 8000

/** 読むだけで開く大きさ（SPEC v05 の条件 d。数字は仮）。 */
export const LARGE_DOC_BYTES = 2 * 1024 * 1024
export const LARGE_DOC_BLOCKS = 5000

export interface DocBodyProps {
  /** 文書の ID（画像の URL と、画像を上げる先。T2a-7）。無ければ、画像は描かず、上げられない。 */
  artifactId?: string
  doc: Y.Doc
  awareness: Awareness
  /** 打てるか（部屋が書いてよいと言い、外枠で「編集中」が選ばれている）。 */
  canType: boolean
  /** 部屋の受け口（日本語入力の守り）。テストでは無いこともある。 */
  room?: GateTarget | null
  /** エディターができた・壊した（テストが使う）。 */
  onEditor?(editor: DocEditor | null): void
  /** 道具の帯（T2a-6）を置く場所（文書の画面の上）。無ければ本文の上に描く。 */
  toolbarSlot?: HTMLElement | null
  /**
   * 選んだ文字へのコメント（T2a-8）。コメントを読める人（コメント以上）のときだけ渡す。印を描き、浮く帯に
   * 「コメント」を出す（書けない人には出さない）。
   */
  comments?: { artifactId: string; viewerId: string; canWrite: boolean; loaded: boolean } | null
  /**
   * 1文字のキー `C` で、選んだ文字にコメントを書き始められる（役割が読むだけの人＝見る人・コメントの人だけ。T2b-4）。
   * 編集の人は、打てない間（読み込み中・つなぎ直し・閲覧する）も c を字のつもりで打つので、既定は受けない。
   */
  commentKey?: boolean
  /**
   * 見せるタブ（T2b-9。文書の画面がタブの欄で選んだもの）。無ければ（undefined）、最初のタブ。
   */
  tabId?: string | null
  /** 見せるタブの名前（タブが2つ以上のとき、本文の読み上げの名前に添える）。 */
  tabLabel?: string | null
  /**
   * 本文の横のコメントの出し方（T2b-13。D10。文書の画面が幅から決める）。`cards` は本文の右にカード、`icons` は右の
   * 余白にアイコン。無ければ（`none`）出さない。コメントを読める人（`comments`）にだけ効く。
   */
  commentPlacement?: CommentPlacement
}

/** 文書の最初のタブ（タブを選ばない使い方。タブの一覧は部屋だけが書く）。 */
function useFirstTab(doc: Y.Doc): string | null {
  const [tab, setTab] = useState<string | null>(() => listTabs(doc)[0]?.id ?? null)
  useEffect(() => {
    const tabs = tabsArray(doc)
    const read = () => setTab(listTabs(doc)[0]?.id ?? null)
    read()
    tabs.observe(read)
    return () => tabs.unobserve(read)
  }, [doc])
  return tab
}

/** 大きい文書か（開いたときに1度だけ測る）。 */
export function isLargeDoc(doc: Y.Doc, tabId: string): boolean {
  if (tabBody(doc, tabId).length > LARGE_DOC_BLOCKS) return true
  return Y.encodeStateAsUpdate(doc).byteLength > LARGE_DOC_BYTES
}

/** カーソルの札の中身と色（名前は部屋が入れたものだけ。文字として入れる。HTML にしない）。 */
function paintCaret(el: HTMLElement, peer: CaretPeer) {
  const agent = peer.kind === 'agent'
  const tone = agent ? AGENT_TONE : toneOf(peer.id ?? String(peer.clientId))
  const name = safeName(peer.name) ?? t('doc.someone')
  el.className = cn('doc-caret', tone.text)
  el.dataset.kind = agent ? 'agent' : 'person'
  el.dataset.client = String(peer.clientId)
  if (peer.id) el.dataset.cursor = peer.id
  else delete el.dataset.cursor
  el.title = t('doc.cursor', { name })
  let flag = el.firstElementChild as HTMLElement | null
  if (!flag) {
    flag = document.createElement('span')
    el.append(flag)
  }
  flag.className = cn('doc-caret-flag', tone.bg)
  flag.textContent = agent ? t('doc.agentName', { name }) : name
}

/** ほかの人とエージェントのカーソルの描き方（スライドの欄のエディターも借りる。TL-4）。 */
export const caret = {
  render(peer: CaretPeer): HTMLElement {
    const el = document.createElement('span')
    el.setAttribute('aria-hidden', 'true')
    paintCaret(el, peer)
    return el
  },
  selection(peer: CaretPeer) {
    const agent = peer.kind === 'agent'
    return { class: (agent ? AGENT_TONE : toneOf(peer.id ?? String(peer.clientId))).wash }
  },
}

/** 相手の状態の user（部屋が入れたもの）を、札に描く形に読む。 */
function peerFromState(clientId: number, state: unknown): CaretPeer {
  const user = (state as { user?: Record<string, unknown> } | null)?.user
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return { clientId, id: str(user?.id), name: str(user?.name), kind: str(user?.kind) }
}

export function DocBody({
  artifactId,
  doc,
  awareness,
  canType,
  room,
  onEditor,
  toolbarSlot,
  comments,
  commentKey = false,
  tabId: chosenTab,
  tabLabel = null,
  commentPlacement = 'none',
}: DocBodyProps) {
  const firstTab = useFirstTab(doc)
  const tabId = chosenTab !== undefined ? chosenTab : firstTab
  const tabLabelRef = useRef(tabLabel)
  tabLabelRef.current = tabLabel
  const hostRef = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<DocEditor | null>(null)
  const [large, setLarge] = useState(false)
  const [unlocked, setUnlocked] = useState(false)
  const [empty, setEmpty] = useState(false)
  const editable = canType && (!large || unlocked)
  // 道具の帯のボタンに名前も出すか（その人だけの設定。設定の画面の「表示」で変える。既定は絵だけ）。
  const { toolbarLabels } = usePreferences()
  const editableRef = useRef(editable)
  editableRef.current = editable
  const probe = useContext(EditorProbeContext)
  const onEditorRef = useRef<(editor: DocEditor | null) => void>(() => {})
  onEditorRef.current = (editor) => {
    onEditor?.(editor)
    probe(editor)
  }
  const [tooBig, setTooBig] = useState(false)
  const hintId = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  // 画像を選ぶ窓を「画像の並び」から開いたか（TE-3）。窓を開く道具ごとに決め直す。
  const rowPickRef = useRef(false)
  const editorRef = useRef<DocEditor | null>(null)
  editorRef.current = editor
  const artifactRef = useRef(artifactId)
  artifactRef.current = artifactId
  // チップ（T2b-7）: 名前は今見られる人の分だけ引く。
  const chipNames = useChipNames(artifactId)
  const chipOptions = chipNames.options

  // 画像を上げて、今のカーソルの所に入れる（T2a-7）。1つずつ上げ、進み具合と断られた理由を知らせる。
  // 何枚かまとめて選んだときは、最初のカーソルの所（ブロックの ID）を覚えて、選んだ順に続けて並べる。上げている間に
  // 人が打っても、ほかの人の変更が届いても、ずれない。上げられなかった1枚は飛ばして詰める（2026-12-06 の直し）。
  // 「画像の並び」（TE-3）で選んだときは、入れ終わった後に、入れた画像を横並びにまとめる（2枚以上入ったとき）。
  const addImages = useCallback(async (files: File[], asRow = false) => {
    const target = artifactRef.current
    if (!target) return
    let spot = editorRef.current?.imageSpot() ?? null
    const inserted: string[] = []
    for (const file of files) {
      const problem = checkImageFile(file)
      if (problem) {
        toast.error(imageProblemText(problem))
        continue
      }
      const id = toast.loading(t('doc.image.uploading', { percent: 0 }))
      try {
        const up = await uploadImage(target, file, (percent) =>
          toast.loading(t('doc.image.uploading', { percent }), { id }),
        )
        const ed = editorRef.current
        const next = ed ? ed.insertImageAt(spot, up.id, altFromName(file.name)) : null
        if (next) {
          spot = next
          if (next.block) inserted.push(next.block)
          // T2b-5: 新しく上げた画像なら、すぐに取り消せる（本文から外し、部屋が受けた後に、上げた画像も取り消す）。
          // 前からこの文書にあった画像（同じ中身）は、ほかの所で使っているかもしれないので、取り消しを出さない。
          if (up.created) {
            toast.success(t('doc.image.added'), {
              id,
              // 読み込み中の知らせ（消えない）を置き換えるので、消える時間を決める。
              duration: UNDO_TOAST_MS,
              action: { label: t('doc.image.undo'), onClick: () => void undoUploadRef.current(target, up.id) },
            })
          } else toast.dismiss(id)
        } else toast.error(t('doc.image.notInserted'), { id })
      } catch (err) {
        toast.error(
          err instanceof ImageUploadError ? imageProblemText(err.problem, err.limitText) : imageProblemText('failed'),
          { id },
        )
      }
    }
    if (asRow && inserted.length >= 2) editorRef.current?.run({ type: 'wrapGallery', blocks: inserted })
  }, [])
  // 上げた直後の取り消し（T2b-5）: 本文から外す → 画像を取り消す。取り消せなければ、理由を出す（本文から外したのは、
  // 取り消しの履歴で戻せる）。
  const undoUpload = useCallback(async (target: string, attachment: string) => {
    editorRef.current?.run({ type: 'removeImages', attachment })
    try {
      await removeJustUploaded(target, attachment)
      toast.success(t('doc.image.undone'))
    } catch (err) {
      toast.error(removeProblemText(err instanceof ImageRemoveError ? err.problem : 'failed'))
    }
  }, [])
  const undoUploadRef = useRef(undoUpload)
  undoUploadRef.current = undoUpload
  const [imagesOpen, setImagesOpen] = useState(false)
  const addImagesRef = useRef(addImages)
  addImagesRef.current = addImages

  // エディターを作る（文書かタブが替わったら作り直す）。読み込み中を先に描いてから作る（大きい文書は作るのが重い）。
  useEffect(() => {
    const host = hostRef.current
    if (!host || !tabId) return
    let made: DocEditor | null = null
    let alive = true
    const big = isLargeDoc(doc, tabId)
    setLarge(big)
    setUnlocked(false)
    const timer = setTimeout(() => {
      if (!alive) return
      made = createDocEditor({
        element: host,
        doc,
        tabId,
        awareness,
        editable: editableRef.current && !big,
        label: tabLabelRef.current ? t('doc.body.labelTab', { tab: tabLabelRef.current }) : t('doc.body.label'),
        // エディターの中の部品の読み上げの名前も、画面の言葉で渡す（無いと Tiptap の英語のまま）。
        labels: {
          checkbox: checkboxLabel,
          callout: (kind) => (isCalloutKind(kind) ? t(`doc.callout.${kind}`) : kind),
          convertQuote: (kind) =>
            t('doc.callout.convert', { kind: isCalloutKind(kind) ? t(`doc.callout.${kind}`) : kind }),
        },
        caret,
        maxChangeBytes: MAX_CHANGE_BYTES,
        // 画像の URL は、その文書の添付の経路だけ（T2a-7）。文書の中の値は ID だけ。
        images: {
          src: (attachment) => (artifactRef.current ? attachmentUrl(artifactRef.current, attachment) : null),
          brokenLabel: t('doc.image.broken'),
        },
        onImageFiles: (files) => void addImagesRef.current(files),
        chips: chipOptions,
        // 図とグラフ（T2b-12）: 図は中身のオリジンの枠で描き、絵だけを受け取る（doc/diagram）。
        diagrams: diagramOptions(),
      })
      setEditor(made)
      setEmpty(made.isEmpty())
      onEditorRef.current?.(made)
    }, 0)
    return () => {
      alive = false
      clearTimeout(timer)
      if (made) {
        onEditorRef.current?.(null)
        made.destroy()
      }
      setEditor(null)
    }
  }, [doc, awareness, tabId, chipOptions])

  // チップの名前を読む（開いたとき、本文のメンションが変わったとき）。
  const reloadNames = chipNames.reload
  useEffect(() => {
    if (!editor) return
    reloadNames(editor)
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = editor.on('change', () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => reloadNames(editor), 300)
    })
    const refresh = setInterval(() => reloadNames(editor, true), NAMES_REFRESH_MS)
    const onVisible = () => document.visibilityState === 'visible' && reloadNames(editor, true)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      if (timer) clearTimeout(timer)
      clearInterval(refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [editor, reloadNames])

  // 明るい画面・暗い画面を切り替えたら、図とグラフを、その色の組で描き直す（T2b-12）。
  const scheme = useColorScheme()
  useEffect(() => {
    void scheme
    editor?.refreshDiagrams()
  }, [editor, scheme])

  // タブの名前が変わったら、本文の読み上げの名前も替える（T2b-9）。
  useEffect(() => {
    if (!editor) return
    editor.setLabel(tabLabel ? t('doc.body.labelTab', { tab: tabLabel }) : t('doc.body.label'))
  }, [editor, tabLabel])

  // 打てるかが変わったら、エディターに知らせる。
  useEffect(() => {
    if (editor && editor.isEditable() !== editable) editor.setEditable(editable)
  }, [editor, editable])

  // 日本語入力の守り（部屋の受け口でためる）。
  useEffect(() => {
    if (!editor || !room) return
    return guardComposition(editor, room)
  }, [editor, room])

  // 相手の名前が変わった（部屋が権限を聞き直して、表示名を入れ直した）とき、札を描き直す。エディターは、同じ相手の
  // 札（接続ごとの飾り）を作り直さずに使い回すため。
  useEffect(() => {
    const host = hostRef.current
    if (!editor || !host) return
    const repaint = () => {
      const states = awareness.getStates()
      for (const el of host.querySelectorAll<HTMLElement>('.doc-caret[data-client]')) {
        const id = Number(el.dataset.client)
        if (states.has(id)) paintCaret(el, peerFromState(id, states.get(id)))
      }
    }
    awareness.on('change', repaint)
    return () => awareness.off('change', repaint)
  }, [editor, awareness])

  // 大きすぎる変更（貼り付けなど）は、送る前にエディターが止める。理由を出し、次に打ったら消す。
  // 消すのは手元の編集で中身が変わった時だけ（`change` は、コメントの印の描き直しや相手のカーソルでも出て、
  // 理由を読む前に消していた。TF-8）。
  useEffect(() => {
    if (!editor) return
    const offs = [editor.on('tooLarge', () => setTooBig(true)), editor.on('localEdit', () => setTooBig(false))]
    return () => {
      for (const off of offs) off()
    }
  }, [editor])

  // 空の文書の案内（打てる人にだけ）。大きい文書では測らない（空ではない）。
  useEffect(() => {
    if (!editor || large) return
    const read = () => setEmpty(editor.isEmpty())
    read()
    return editor.on('change', read)
  }, [editor, large])

  // 浮く帯の「コメント」: 今選んでいる文字で、右の欄に下書きを出す（T2a-8）。
  const commentArtifact = comments?.artifactId
  const commentViewer = comments?.viewerId
  const commentWrite = comments?.canWrite === true
  const startComment = useCallback(() => {
    if (!editor || !tabId || !commentArtifact || !commentViewer) return
    const target = editor.commentTarget()
    if (target) commentStore(commentArtifact, commentViewer).startDraft({ ...target, tabId })
  }, [editor, tabId, commentArtifact, commentViewer])

  if (!tabId) return <RoomLoading variant="doc" />
  return (
    // 列は minmax(0, 1fr)（grid-cols-1）。長い行のコードで本文が広がらない（2026-12-07）。
    <div className="grid grid-cols-1 gap-4">
      {large && canType && !unlocked ? (
        <div
          role="status"
          className="grid gap-2 rounded-(--radius-box) bg-(--color-bg-sunken) px-5 py-4"
          data-testid="doc-large"
        >
          <p className="text-ui font-semibold">{t('doc.large.title')}</p>
          <p className="text-small text-(--color-text-sub)">{t('doc.large.body')}</p>
          <div className="mt-2">
            <Button
              type="button"
              onClick={() => {
                setUnlocked(true)
                editor?.focus()
              }}
            >
              {t('doc.large.edit')}
            </Button>
          </div>
        </div>
      ) : null}
      {editor ? null : <RoomLoading variant="doc" />}
      <div className="relative">
        {editor && empty ? (
          <p
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 text-doc text-(--color-text-muted)"
          >
            {editable ? t('doc.body.placeholder') : t('doc.empty.readOnly')}
          </p>
        ) : null}
        <div ref={hostRef} className="doc-editor" data-testid="doc-editor" data-large={large ? '' : undefined} />
        {editor && comments && commentPlacement !== 'none' ? (
          <CommentMargin
            editor={editor}
            host={hostRef.current}
            artifactId={comments.artifactId}
            viewerId={comments.viewerId}
            tabId={tabId}
            placement={commentPlacement}
          />
        ) : null}
      </div>
      {/* 道具の帯（打てる人にだけ）。浮く帯は本文のすぐ後ろに置く（本文から Tab で届く）。 */}
      <DocTools
        editor={editor}
        host={hostRef.current}
        editable={editable}
        slot={toolbarSlot}
        showLabels={toolbarLabels}
        onComment={commentWrite ? startComment : undefined}
        commentKey={commentKey}
        onImage={
          artifactId
            ? () => {
                rowPickRef.current = false
                fileRef.current?.click()
              }
            : undefined
        }
        onImageRow={
          artifactId
            ? () => {
                rowPickRef.current = true
                fileRef.current?.click()
              }
            : undefined
        }
        onImages={artifactId ? () => setImagesOpen(true) : undefined}
      />
      {/* スマホでリンクを押したときの吹き出し（2026-12-11。打てるときだけ。読むだけのときはブラウザーがそのまま開く）。 */}
      {editor && editable ? <LinkTap editor={editor} host={hostRef.current} /> : null}
      {artifactId && editable && editor ? (
        <DocMentionPicker editor={editor} artifactId={artifactId} keyHandler={chipNames.keyHandler} />
      ) : null}
      {artifactId && editable ? (
        <ImageList artifactId={artifactId} open={imagesOpen} onOpenChange={setImagesOpen} />
      ) : null}
      {artifactId && editable ? (
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          hidden
          aria-label={t('doc.image.pick')}
          data-testid="doc-image-input"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            const asRow = rowPickRef.current
            rowPickRef.current = false
            if (files.length > 0) void addImages(files, asRow)
          }}
        />
      ) : null}
      {editor && comments ? (
        <CommentMarks
          editor={editor}
          host={hostRef.current}
          artifactId={comments.artifactId}
          viewerId={comments.viewerId}
          tabId={tabId}
          loaded={comments.loaded}
        />
      ) : null}
      {tooBig ? (
        <p id={hintId} role="alert" className="text-small text-destructive">
          {t('doc.tooBig', { message: formatBytes(LIMITS.messageBytes), limit: formatBytes(LIMITS.artifactBytes) })}
        </p>
      ) : null}
      {editor && !editable ? <p className="sr-only">{t('doc.body.readOnlyHint')}</p> : null}
    </div>
  )
}
