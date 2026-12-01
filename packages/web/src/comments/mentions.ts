// コメントの欄のメンション（T2b-7）の、DOM を使わない小さな道具。
//
// 元にしたもの: Glance の packages/web/src/lib/mentions.ts（MIT。NOTICE の 1.1）。`mentionQuery`（`@` の言葉を
// 探す決まり）を引き継いだ。変えたもの:
//   - 名前の無い人に、メールを代わりに出さない（SPEC v03 6.1「表示名」）。候補の答えにメールは無い。
//   - 欄には `@名前` と見せ、送るときに `@[名前](person:ID)` に直す（`toTokens`）。サーバーは名前を空にして持ち、
//     読むときに、今見られる人の名前だけを返す。直すときは、逆に `@名前` に戻す（`fromTokens`）。
//   - 知らせの開く先（notificationHref）は持ってこなかった（開く先は shell/notifications の noticeHref）。

export interface MentionUser {
  id: string
  /** 表示名（無ければ null）。メールは持たない。 */
  name: string | null
}

/** 欄に見せる名前（名前が無ければ、画面の「利用者」）。 */
export const mentionLabel = (u: MentionUser, unnamed: string): string => u.name?.trim() || unnamed

/**
 * カーソルの直前の `@…`（候補を出す元）。`@` は、文の頭か空白の後（`a@b.com` では出さない）。`@` からカーソルまでに
 * 空白が無いこと。`query` は `@` の後に打った字（`@` だけなら空）、`start` は `@` の位置。
 */
export function mentionQuery(text: string, caret: number): { query: string; start: number } | null {
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i]
    if (ch === '@') {
      const prev = i > 0 ? text[i - 1]! : ''
      if (i === 0 || /\s/.test(prev)) return { query: text.slice(i + 1, caret), start: i }
      return null // 語にくっついた `@`（メールの形）は、候補を出さない
    }
    if (ch !== undefined && /\s/.test(ch)) return null
  }
  return null
}

/**
 * カーソルの所の `@…` を `@名前 `（後ろに空白）に置き換える。新しい文と、入れた名前の後ろのカーソルの位置。
 * `@…` が無ければ、そのまま。
 */
export function insertMention(
  text: string,
  caret: number,
  user: MentionUser,
  unnamed: string,
): { text: string; caret: number } {
  const active = mentionQuery(text, caret)
  if (!active) return { text, caret }
  const head = `${text.slice(0, active.start)}@${mentionLabel(user, unnamed)} `
  return { text: head + text.slice(caret), caret: head.length }
}

/** 選んだ人（欄の `@名前` と、その人の ID）。 */
export interface PickedMention {
  id: string
  label: string
}

const escapeLabel = (label: string) => label.replace(/[\]\\]/g, '\\$&')

/**
 * 送る形にする: 欄の `@名前`（選んだ人のもの。後ろが字の続きでないもの）を `@[名前](person:ID)` に直す。消された
 * `@名前` の人は入らない。返す `people` は、本文に入った人の ID。
 */
export function toTokens(text: string, picked: readonly PickedMention[]): { body: string; people: string[] } {
  // 長い名前から当てる（「梅野」と「梅野真」の両方を選んだとき、短い方が長い方の頭を取らない）。
  const order = [...new Map(picked.map((p) => [p.label, p])).values()].sort((a, b) => b.label.length - a.label.length)
  if (order.length === 0) return { body: text, people: [] }
  const people = new Set<string>()
  let out = ''
  let i = 0
  while (i < text.length) {
    const atStart = text[i] === '@' && (i === 0 || /\s/.test(text[i - 1]!))
    const hit = atStart
      ? order.find((p) => {
          if (!text.startsWith(`@${p.label}`, i)) return false
          const next = text[i + 1 + p.label.length]
          return next === undefined || !/[\p{L}\p{N}_]/u.test(next)
        })
      : undefined
    if (hit) {
      out += `@[${escapeLabel(hit.label)}](person:${hit.id})`
      people.add(hit.id)
      i += 1 + hit.label.length
    } else {
      out += text[i]
      i++
    }
  }
  return { body: out, people: [...people] }
}

/** 本文の中のメンションの形（サーバーと同じ。名前の部分は使わない）。 */
const TOKEN = /@\[((?:\\.|[^\]\\\n]){0,200})\]\(person:([A-Za-z0-9_-]{1,64})\)/g

export type BodyPart = { text: string } | { mention: string }

/** 本文を、文字とメンション（人の ID）に分ける（描くため）。 */
export function splitMentions(body: string): BodyPart[] {
  const out: BodyPart[] = []
  let last = 0
  for (const m of body.matchAll(TOKEN)) {
    if (m.index > last) out.push({ text: body.slice(last, m.index) })
    out.push({ mention: m[2]! })
    last = m.index + m[0].length
  }
  if (last < body.length) out.push({ text: body.slice(last) })
  return out
}

/**
 * 直す形にする: `@[…](person:ID)` を `@名前` に戻し、選んだ人の一覧を作る。名前は今の名前（`names`）。見られない人は
 * `hidden`（その人のメンションは、そのまま残る。直しで足すのではないので、サーバーも断らない）。
 */
export function fromTokens(
  body: string,
  names: ReadonlyMap<string, string | null>,
  hidden: string,
  unnamed: string,
): { text: string; picked: PickedMention[] } {
  const picked = new Map<string, PickedMention>()
  const text = splitMentions(body)
    .map((part) => {
      if ('text' in part) return part.text
      const label = names.has(part.mention) ? names.get(part.mention)?.trim() || unnamed : hidden
      picked.set(part.mention, { id: part.mention, label })
      return `@${label}`
    })
    .join('')
  return { text, picked: [...picked.values()] }
}
