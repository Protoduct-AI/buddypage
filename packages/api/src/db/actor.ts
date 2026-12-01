// 「だれがしたか」の4つの列（versions・comment_threads・comments・events・approvals・audit_log）。
// 「誰か」（src/types.ts の Person）から、そのまま作る。自分で列を組み立てない。
//
//   await db.insert(comments).values({ threadId, body, ...actorOf(c.get('person')) })
//
// 読み方（SPEC 5.2 の言葉との対応）:
//   作った主体  … actorVia が 'session' なら人、'api_key'・'oauth' ならエージェント、'system' ならサーバー自身
//   主体の ID   … エージェントは actorCredentialId（API キーの ID か、OAuth の許可の ID）。人は actorUserId
//   頼んだ人    … requestedBy（エージェントのとき）

import type { Person } from '../types'

export interface ActorColumns {
  actorVia: 'session' | 'api_key' | 'oauth' | 'system'
  actorUserId: string | null
  actorCredentialId: string | null
  requestedBy: string | null
}

/**
 * 「誰か」を、列の値にする。`requestedBy` は、エージェントに頼んだ人が、鍵・許可を出した人と違うとき
 * （段2a の「エージェントに送る」）にだけ渡す。渡さなければ、鍵・許可を出した人。
 */
export function actorOf(person: Person, requestedBy?: string): ActorColumns {
  if (person.via === 'session') {
    return { actorVia: 'session', actorUserId: person.userId, actorCredentialId: null, requestedBy: null }
  }
  return {
    actorVia: person.via,
    actorUserId: person.userId,
    actorCredentialId: person.credentialId,
    requestedBy: requestedBy ?? person.userId,
  }
}

/** サーバー自身がしたこと（自動で写した版、定期の処理）。 */
export const SYSTEM_ACTOR: ActorColumns = {
  actorVia: 'system',
  actorUserId: null,
  actorCredentialId: null,
  requestedBy: null,
}
