import type { compactJa } from '../ja/compact'

export const compactEn: Record<keyof typeof compactJa, string> = {
  'compact.button': 'Compact',
  'compact.hint': 'Drops the edit history and keeps only what is here now. The earlier content stays in Versions.',
  'compact.busy': 'Compacting…',
  'compact.done': 'Compacted. What is here now has not changed.',
  'compact.tooSoon': 'This was compacted a moment ago. Wait a little, then try again.',
  'compact.nothing': 'There is nothing here yet.',
  'compact.failed': 'It could not be compacted. Nothing was changed.',
  'compact.rebased.title': 'Some changes could not be re-applied',
  'compact.rebased.body':
    'While this was being compacted, {count} of your changes (inserting or deleting rows and columns, writing to places that are gone, and so on) could not be re-applied. Make them again if you need them.',
  'compact.dismiss': 'Close',
  'compact.slides.near': 'These slides’ edit history is getting large. Compact to keep only what is here now.',
  'compact.slides.full': 'These slides’ edit history is full. Compact, or make a copy, to keep going.',
}
