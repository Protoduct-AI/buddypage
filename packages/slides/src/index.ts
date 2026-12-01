// @app/slides: スライドの決まりを、この1つのパッケージの裏に置く（SPEC v07 5章、TL-1）。サーバーでも動く（DOM を使わない）。
// 部屋（TL-2）、道具（TL-3）、画面（TL-4・TL-5）が同じものを使う。
//
// 欄の中身は文書のタブ（`@app/editor`）。ここは、その決まりを欄ごとに狭め、スライドのマップ（`@app/ykv`）を持つ。
export { checkDeck, type DeckProblem, type DeckProblemReason } from './check'
export {
  BLOCK_GAP_EM,
  BOLD_WIDEN,
  estimateHeight,
  fitPlace,
  fitSlide,
  fitSlot,
  ITEM_GAP_EM,
  LIST_INDENT_EM,
  type SlotFit,
  type TextStyle,
  WRAP_SAFETY_PX,
} from './fit'
export {
  cryptoRandom,
  isSlideId,
  newSlideId,
  parseSlotTabId,
  type Random,
  SLIDE_ID_RANDOM_CHARS,
  slotTabId,
} from './ids'
export {
  type Box,
  isLayoutName,
  isSlotName,
  LAYOUT_NAMES,
  type LayoutName,
  LAYOUTS,
  type LayoutSpec,
  placeOf,
  SLOT_KIND,
  SLOT_KINDS,
  SLOT_NAMES,
  type SlotKind,
  type SlotName,
  type SlotPlace,
  slotsOf,
} from './layouts'
export { MAX_LIST_LEVELS, MAX_ORDER_KEY_CHARS, MAX_SLIDES, MAX_SLOT_CHARS, SLIDE_HEIGHT, SLIDE_WIDTH } from './limits'
export { readSlotMarkdown, type SlotRead, writeSlotMarkdown } from './markdown'
export { compareOrder, isOrderKey, keyBetween, keysBetween } from './order'
export {
  ALLOWED_PARTS,
  allowedParts,
  checkSlotNodes,
  partName,
  slotAllowsChild,
  slotAllowsMark,
  slotChars,
  slotMarkTypes,
  slotNodeTypes,
  type SlotProblem,
  type SlotProblemReason,
} from './slot'
export {
  addSlide,
  checkSlideEntry,
  clearOrphanSlots,
  createDeck,
  deletedSlideIds,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  isLayoutRecord,
  type LayoutRecord,
  moveSlide,
  type NewSlide,
  orphanKeys,
  orphanSlots,
  parseSlideKey,
  readSlides,
  readSlotNodes,
  setLayout,
  setSlotNodes,
  SLIDE_FIELDS,
  type SlideField,
  slideKey,
  SLIDES_KEY,
  SlidesError,
  type SlidesErrorCode,
  slidesKv,
  type SlideView,
  slotRoot,
  slotRootName,
} from './yjs'
