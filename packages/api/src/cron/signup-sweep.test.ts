// TU-6（SPEC_open_abuse_v01）: 本体の定期の処理 `signup-sweep`。差し込み口が無い配置（OSS 版）では何もしない。
// 消す中身（クラウド版の `signup.sweep`）は、packages/cloud の signup/caps.test.ts が見る。
import { describe, expect, test } from 'bun:test'
import { JOBS } from './index'
import { signupSweep } from './signup-sweep'

describe('signup-sweep (TU-6)', () => {
  test('without a signup slot (OSS) the job does nothing and touches no binding', async () => {
    expect(JOBS).toContain(signupSweep)
    // DB の束ねが無いので、触れば落ちる。
    await signupSweep.run({} as never, {} as never)
    await signupSweep.run({ WRITE_FREEZE: '1' } as never, {} as never)
  })
})
