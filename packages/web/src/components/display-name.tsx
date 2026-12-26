// 表示名を決める部品（TV-2）。設定の「表示名」と、招待の所の一言（名前を入れる誘い）で使う。
// 置き場は lib/my-name.ts。名前を決められるのは、ログインに名前が無い人だけ（サーバーの `nameEditable`）。
//
// 決まり:
// - 誘いは、名前が無く、決められる人にだけ出す。招待そのものは止めない（名前が無くても送れる）。
// - 名前の決まり（1〜40文字、リンクやメールアドレスに見えない）は、サーバーが決める。画面は断りの理由を出すだけ。
// - 名前は React の文字としてだけ出す。
import { storageKey } from '@app/shared'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { limitText } from '@/lib/limit-text'
import { saveMyName, useMyName } from '@/lib/my-name'

function reasonText(error: unknown): string {
  const limit = limitText(error)
  if (limit) return limit
  if (error instanceof ApiError) {
    if (error.message === 'invalid_name') return t('settings.profile.error.invalid')
    if (error.message === 'name_from_login') return t('settings.profile.error.fromLogin')
  }
  return t('settings.profile.error.other')
}

/** 名前の欄と「保存する」。`initial` は今の名前。 */
export function DisplayNameForm({ initial, onSaved }: { initial: string | null; onSaved?: (name: string) => void }) {
  const ids = useId()
  const [value, setValue] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || value.trim() === '') return
    setBusy(true)
    setProblem(null)
    try {
      const saved = await saveMyName(value)
      setValue(saved)
      toast.success(t('settings.profile.saved'))
      onSaved?.(saved)
    } catch (error) {
      setProblem(reasonText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid grid-cols-1 gap-2">
      <label htmlFor={`${ids}-name`} className="text-caption text-muted-foreground">
        {t('settings.profile.label')}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={`${ids}-name`}
          value={value}
          autoComplete="name"
          maxLength={80}
          aria-describedby={`${ids}-help`}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => setValue(event.target.value)}
          className="min-w-48 flex-1"
        />
        <Button type="submit" disabled={busy || value.trim() === ''}>
          {t('settings.profile.save')}
        </Button>
      </div>
      <p id={`${ids}-help`} className="text-caption text-muted-foreground">
        {t('settings.profile.help')}
      </p>
      {problem ? (
        <p role="alert" className="text-small text-destructive">
          {problem}
        </p>
      ) : null}
    </form>
  )
}

/**
 * 招待の所の一言（2d）: 名前が無いと、招待のメールに「ほかの利用者」と出る。名前を入れる欄も添える。
 * 名前が無く、ここで決められる人にだけ出す。保存したら消える。
 */
export function NameNudge() {
  const me = useMyName()
  if (!me.loaded || !me.editable || me.name !== null) return null
  return (
    <div data-slot="name-nudge" className="grid grid-cols-1 gap-2 rounded-(--radius-box) bg-secondary p-4 text-small">
      <p>{t('settings.profile.nudge')}</p>
      <DisplayNameForm initial={null} />
    </div>
  )
}

const ASK_LATER_KEY = storageKey('name-ask-later')

/** 「あとで」を覚える鍵（人ごと。同じブラウザーの別のアカウントには効かせない）。 */
export const askLaterKey = (userId: string) => `${ASK_LATER_KEY}:${userId}`

function askedLater(userId: string): boolean {
  try {
    return localStorage.getItem(askLaterKey(userId)) === '1'
  } catch {
    return false
  }
}

/** 枠が消えた後、焦点を画面の見出し（h1）へ移す（body に落とさない）。 */
function focusPageHeading(from: HTMLElement | null) {
  const heading = from?.closest('main')?.querySelector('h1') ?? document.querySelector('h1')
  if (!(heading instanceof HTMLElement)) return
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
  heading.focus()
}

/**
 * 登録の後に名前を聞く（TV-2。優先2「新規登録で名前を聞く」）。一覧の上に出す。ログイン（提供元）の登録の画面は
 * 触らず、本体で聞く（提供元の設定を変えずに済み、すでに登録した人にも効く）。
 * 名前が無く、ここで決められる人にだけ出す。「あとで」はこのブラウザーに人ごとに覚える（設定の「表示名」からいつでも入れられる）。
 * 保存・「あとで」で枠が消えたら、焦点は画面の見出しへ。
 */
export function NameAsk() {
  const me = useMyName()
  const ids = useId()
  const [dismissed, setDismissed] = useState(false)
  // 枠を閉じたら焦点を移す印（保存は置き場の名前が先に変わって枠が消えるので、送るときに立てる。断られても枠は残るだけ）。
  const moveFocus = useRef(false)
  const shown =
    !dismissed && me.loaded && me.editable && me.name === null && me.userId !== null && !askedLater(me.userId)
  const parent = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (shown || !moveFocus.current) return
    moveFocus.current = false
    focusPageHeading(parent.current)
  }, [shown])
  if (!shown) return null
  const close = () => {
    moveFocus.current = true
  }
  const skip = () => {
    try {
      localStorage.setItem(askLaterKey(me.userId as string), '1')
    } catch {
      /* 覚えられなくても、今は閉じる */
    }
    close()
    setDismissed(true)
  }
  return (
    <section
      ref={(el) => {
        if (el) parent.current = el.parentElement
      }}
      onSubmitCapture={close}
      aria-labelledby={`${ids}-title`}
      data-slot="name-ask"
      className="mb-8 grid max-w-180 grid-cols-1 gap-3 rounded-(--radius-card) bg-secondary p-5"
    >
      <h2 id={`${ids}-title`} className="text-h3">
        {t('settings.profile.ask.title')}
      </h2>
      <p className="text-small text-(--color-text-sub)">{t('settings.profile.ask.body')}</p>
      <DisplayNameForm initial={null} />
      <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={skip}>
        {t('settings.profile.ask.later')}
      </Button>
    </section>
  )
}
