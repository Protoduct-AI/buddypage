import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageEn: Record<keyof typeof approvalPageJa, string> = {
  'approval.kind.page': 'Page',
  'approval.title.pageEdit': 'An agent wants to change a publicly shared page',
  'approval.page.lead':
    'This page is shared through a public link. If you approve, people with the link will see the changed page, and its code will run for them.',
  'approval.page.binding':
    'If the sharing or title changes before you approve, this request can no longer be used. It is also not carried out if a text it replaces is no longer in exactly one place.',
  'approval.page.bindingVersion':
    'If the page source or format changes at all, or the sharing or title changes, before you approve, this request can no longer be used.',
  'approval.page.create': 'The format and source below are put into the empty page.',
  'approval.page.summary': 'Replace {replaced} · rewrite {rewritten} · format {format}',
  'approval.page.format': 'Format: {before} → {after}',
  'approval.page.details': 'Changed places ({n})',
  'approval.page.hunk': 'Place {n}',
  'approval.page.line': 'From line {line}',
  'approval.page.removed': 'Removed text',
  'approval.page.added': 'Added text',
  'approval.page.context': 'Around it (unchanged)',
  'approval.page.clipped': '… (shortened)',
  'approval.page.empty': '(none)',
  'approval.page.coarse':
    'This place is too large to narrow down: the removed and added text also contain unchanged text.',
  'approval.page.spaces':
    'Changes that are only spaces, and spaces at line ends, are shown with "·" for a space, "→" for a tab, "↵" for a line break, and other spaces (such as no-break spaces) in the ⟦U+00A0⟧ form.',
  'approval.page.none': 'The source does not change.',
  'approval.page.code':
    'The source is shown as text and is not run here. If you approve, it runs inside an isolated frame on the screens of people who open the page.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid diagram',
  'approval.state.approved.bodyPage': 'The page was changed.',
  'approval.state.notCarriedOut.bodyPage':
    'The approval was received, but we could not confirm the change was made. Open the page to check; if it did not change, ask the agent to request it again.',
  'approval.invalid.content_changed_page':
    'The page was changed after the request, so the change can no longer be applied as asked (a text to replace is gone or is now in more than one place, or the source or format changed).',
}
