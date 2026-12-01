// 部屋の点検と修復（管理者）（T1-4b。SPEC 6.2「壊れた記録」、6.3）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   POST /api/admin/artifacts/:id/room/repair   本文 { mode: 'check' | 'quarantine' | 'revert-to-snapshot',
//                                                       expectHash?, acceptLoss? }
//
// 決まり:
// - app.ts は触らない。経路は、このファイルの中で足す。
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - 権限は、authz の1つの関数で決める（T1-3）。**その文書の組織の管理者（admin・owner）だけ**。人だけ（API キーと
//   エージェントは使えない）。文書の操作 `admin.room_repair` の決まりを使う（組織の admin 以上・セッションのみ・ごみ箱の中は断る）。
//   権限が無い人には、文書が無いのと同じ 404 を返す。
// - **中身を画面に出さない。** 部屋の答え（数とハッシュだけ）をそのまま返す（room/repair.ts）。
// - 使うたびに（点検だけでも）、監査の記録に残す。
// - 元にする Glance のファイル（止め置きの台帳（T1-4b） の admin.ts）は、サイトの管理の道で、部屋の修復とは
//   別のもの。ここには写していない（報告の「頼みたい変更」を見る）。

import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { authorize } from '../authz'
import { actorOf } from '../db/actor'
import { artifacts, auditLog } from '../db/schema'
import { type RepairOutcome, isRepairRequest } from '../room/repair'
import { ARTIFACT_ID_PATTERN, ROOM_PATH, roomRequest, roomStub } from '../room/wire'
import type { AppEnv } from '../types'

export const admin = new Hono<AppEnv>()

const notFound = () => apiError('not_found', 'There is nothing at this address.')

admin.post('/admin/artifacts/:id/room/repair', async (c) => {
  const id = c.req.param('id')
  if (!ARTIFACT_ID_PATTERN.test(id)) return c.json(notFound(), API_STATUS.notFound)
  const person = c.get('person')
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    body = null
  }
  if (!isRepairRequest(body)) {
    return c.json(
      apiError('bad_request', 'The repair request is not valid.', 'Send mode, and expectHash to change anything.'),
      400,
    )
  }

  const db = c.get('db')
  const [artifact] = await db
    .select({ orgId: artifacts.orgId, kind: artifacts.kind })
    .from(artifacts)
    .where(eq(artifacts.id, id))
    .limit(1)
  if (!artifact || (artifact.kind !== 'doc' && artifact.kind !== 'board')) {
    return c.json(notFound(), API_STATUS.notFound)
  }
  // 文書の操作 admin.room_repair（組織の admin・owner、人だけ、ごみ箱の中は断る）。ごみ箱の中を断るので、
  // 完全削除と修復が重なって、消した後に退避の記録が書かれる道も無い。
  const decision = await authorize(db, person, id, 'admin.room_repair')
  if (!decision.ok) return c.json(notFound(), API_STATUS.notFound)

  let status: number
  let outcome: RepairOutcome | null = null
  try {
    const res = await roomStub(c.env, id).fetch(
      roomRequest(id, ROOM_PATH.repair, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    status = res.status
    const parsed = (await res.json()) as RepairOutcome | { error?: unknown }
    if ('check' in parsed) outcome = parsed
  } catch {
    status = 503
  }

  // 使ったことを残す（中身は入れない: 数とハッシュだけ）。
  const check = outcome?.check
  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...actorOf(person),
    action: `room.repair.${body.mode}`,
    targetType: 'artifact',
    targetId: id,
    artifactId: id,
    detail: {
      status,
      ok: outcome?.ok ?? false,
      ...(outcome && !outcome.ok ? { error: outcome.error } : {}),
      ...(outcome?.ok && outcome.mode !== 'check' ? { quarantined: outcome.quarantined } : {}),
      ...(check ? { records: check.records, bad: check.bad.length, stranded: check.stranded, hash: check.hash } : {}),
      acceptLoss: body.acceptLoss === true,
    },
    createdAt: Date.now(),
  })

  if (!outcome) {
    return c.json(
      apiError('room_unavailable', 'The room could not be checked.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  return c.json(outcome, outcome.ok ? 200 : outcome.status)
})
