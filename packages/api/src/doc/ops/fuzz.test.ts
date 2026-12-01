// T2a-3: でたらめな順番の試し（完了の条件 (4)。中身は src/test/fuzz.ts）。種の数は FUZZ_N で増やせる（既定 40）。
// FUZZ_SEED=n で1つの種だけを回して、中身を出す。
import { describe, expect, mock, test } from 'bun:test'
import { loadRoomClass } from '../../room/testing'
import { runFuzz } from '../../test/fuzz'

const Room = await loadRoomClass(mock.module)
const COUNT = Number(process.env.FUZZ_N ?? 40)
const ONLY = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : undefined
const TIMEOUT = 600_000

describe('でたらめな順番（休眠と立て直し、属性の上書き、2つのエージェント、流す途中の入れ直し）', () => {
  for (const rescue of [true, false]) {
    for (const extra of [false, true]) {
      test(
        `文字を救う仕組み${rescue ? 'あり' : 'なし'}・${extra ? '足した場面つき' : '基本'}`,
        async () => {
          const stats = await runFuzz(Room, { rescue, extra, count: COUNT, ...(ONLY ? { only: ONLY } : {}) })
          console.log(
            JSON.stringify({
              rescue,
              extra,
              seeds: stats.seeds,
              typed: stats.typed,
              kept: stats.kept,
              lost: stats.lost.length,
              rescued: stats.rescued,
              rescueRowsWritten: stats.rescueRowsWritten,
              hits: stats.hits,
              maxPendingBytes: stats.maxPendingBytes,
              pendingSteps: stats.pendingSteps,
            }),
          )
          expect(stats.broken).toEqual([])
          expect(stats.rejected).toEqual([])
          expect(stats.attrMismatch).toEqual([])
          expect(stats.notInsertOnly).toBe(0)
          // 消えた目印は、必ず出来事（text.lost）に残る（黙って消えない）。
          expect(stats.unrecorded).toEqual([])
          if (rescue) {
            // 救う仕組みありでは、消えた目印は 0。
            expect(stats.lost).toEqual([])
            if (extra && stats.seeds >= 20) {
              for (const k of [
                'E1 立て直し',
                'E2 属性の上書き（つなぎ直しをまたぐ）',
                'E3 続けて2回の入れ直し',
                'E4 流す途中の入れ直しと打鍵',
              ]) {
                expect(stats.hits[k] ?? 0).toBeGreaterThan(0)
              }
            }
          } else {
            expect(stats.rescued).toBe(0)
          }
        },
        TIMEOUT,
      )
    }
  }
})
