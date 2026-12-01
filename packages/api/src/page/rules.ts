// ページの部屋の検査（room/validate.ts の `ContentRules`。TP-2）。中身の決まりは check.ts。
//
//   check  当てる前の検査（`prechecks`）と、当てた後の写しの検査（`pageProbeCheck`）。結果は accept か reject だけ（保留を使わない）。
//   afterApply は無い（片づけも打ち消しも要らない。合わない更新は、当てる前か写しで断る）。

import type { CheckInput, ContentRules, RulesVerdict } from '../room/validate'
import { PAGE_CHECK_LIMITS, type PageLimits, pageProbeCheck, prechecks } from './check'

export function pageRules(limits: PageLimits = PAGE_CHECK_LIMITS): ContentRules {
  return {
    check({ decoded }: CheckInput): RulesVerdict {
      const structs = decoded.structs as readonly unknown[]
      const rule = prechecks(structs)
      if (rule !== null) return { verdict: 'reject', rule }
      return { verdict: 'accept', probeCheck: (probe) => pageProbeCheck(probe, structs, limits) }
    },
  }
}

export const pageContentRules: ContentRules = pageRules()
