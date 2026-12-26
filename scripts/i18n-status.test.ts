import { describe, expect, test } from 'bun:test'
import { buildReport, checkPrimary, failures } from './i18n-status'

describe('i18n:status (SPEC_i18n_v01 8.3)', () => {
  test('the current dictionaries pass, normal and strict', async () => {
    expect(failures(await buildReport(false), false)).toEqual([])
    expect(failures(await buildReport(true), true)).toEqual([])
  })

  test('Japanese/English mismatches are always failures', () => {
    expect(checkPrimary({ a: 'A {x}', b: 'B' }, { a: 'A {y}', c: 'C' }).join('\n')).toMatch(
      /not a Japanese key[\s\S]*placeholders[\s\S]*en b: missing/,
    )
  })

  test('strict adds missing, stale and unreviewed heavy keys of beta languages', () => {
    const report = {
      primary: [],
      beta: [
        {
          locale: 'de' as const,
          total: 3,
          translated: 1,
          missing: ['x', 'y'],
          stale: ['z'],
          unreviewed: ['account.delete'],
          problems: [],
        },
      ],
      docs: { problems: [], summary: { english: { files: 0, fresh: 0 }, beta: {}, readmeLanguages: [] } },
    }
    expect(failures(report, false)).toEqual([])
    expect(failures(report, true)).toHaveLength(3)
  })

  test('problems of the translated guides (scripts/i18n-docs.ts) are failures too', () => {
    const report = {
      primary: [],
      beta: [],
      docs: {
        problems: ['docs/zh-Hans/agents.md: stale'],
        summary: { english: { files: 0, fresh: 0 }, beta: {}, readmeLanguages: [] },
      },
    }
    expect(failures(report, false)).toEqual(['docs docs/zh-Hans/agents.md: stale'])
  })
})
