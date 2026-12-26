import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesEn: Record<keyof typeof approvalSlidesJa, string> = {
  'approval.kind.slides': 'Slides',
  'approval.title.slidesEdit': 'An agent wants to change a publicly shared slide deck',
  'approval.slides.lead':
    'This slide deck is shared through a public link. If you approve, people with the link will see the changed slides too.',
  'approval.slides.binding':
    'If a slide or slot it names, or a slide it places things after, changes or is deleted, or the sharing or title changes before you approve, this request can no longer be used.',
  'approval.slides.create': 'All the slides below are placed in the empty deck.',
  'approval.slides.summary': 'Add {added} · change {edited} · reorder {moved} · delete {deleted}',
  'approval.slides.details': 'Slides that change ({n})',
  'approval.slides.row': 'Slide change {n}',
  'approval.slides.number': 'Slide {n}',
  'approval.slides.none': 'No slide changes.',
  'approval.slides.change.add': 'Add',
  'approval.slides.change.edit': 'Change',
  'approval.slides.change.move': 'Reorder',
  'approval.slides.change.delete': 'Delete',
  'approval.slides.layoutChange': 'Layout: {before} → {after}',
  'approval.slides.moved': 'Its place in the order changes.',
  'approval.slides.empty': '(empty)',
  'approval.slides.hiddenSlot':
    'Hidden slot (this layout does not show it, but its content is kept and shows when the layout changes)',
  'approval.slides.slot.title': 'Title',
  'approval.slides.slot.subtitle': 'Subtitle',
  'approval.slides.slot.body': 'Body',
  'approval.slides.slot.body2': 'Body (right)',
  'approval.slides.slot.image': 'Image',
  'approval.slides.slot.notes': 'Speaker notes',
  'approval.slides.chapter': 'Chapter',
  'approval.slides.layout.title': 'Title',
  'approval.slides.layout.section': 'Section',
  'approval.slides.layout.content': 'Title and body',
  'approval.slides.layout.two_column': 'Two columns',
  'approval.slides.layout.image_left': 'Image on the left',
  'approval.slides.layout.image_right': 'Image on the right',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'HTML source (what changes)',
  'approval.slides.deck': 'Whole deck (theme and shared CSS)',
  'approval.slides.css': 'Shared CSS (what changes)',
  'approval.slides.themeDefault': '(default)',
  'approval.slides.theme.colors': 'Colors',
  'approval.slides.theme.fonts': 'Fonts',
  'approval.slides.theme.space': 'Spacing',
  'approval.slides.theme.radius': 'Corner rounding',
  'approval.state.approved.bodySlides': 'The slide deck was changed.',
  'approval.state.notCarriedOut.bodySlides':
    'The approval was received, but we could not confirm the change was made. Open the slide deck to check, and if it did not change, ask the agent to request it again.',
  'approval.invalid.content_changed_slides':
    'After the request, a slide or slot it names, or a slide it places things after, was rewritten, moved or deleted.',
  'approval.slides.layoutRemoved':
    'This request writes slide layouts, which are no longer available. Approving it cannot carry it out. Ask the agent to make the request again with HTML slides.',
}
