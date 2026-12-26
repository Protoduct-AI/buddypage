// @app/board: ホワイトボードの決まりを、この1つのパッケージの裏に隠す（SPEC v06 T3a-1）。サーバーでも画面でも動く
// （DOM を使わない）。部屋（workerd）・API・画面のつなぎが、同じものを使う。
//
// ここからは Excalidraw の型を出さない（このパッケージは Excalidraw に頼らない）。要素は素の JSON（BoardElement）。
export type {
  BoardBinding,
  BoardElement,
  BoardRequest,
  BoundRef,
  FlowStepInput,
  FlowUnit,
  IconName,
  LayoutHint,
  NoteColor,
  NoteInput,
  NoteUnit,
  SectionUnit,
  Sem,
  SemKind,
  TextUnit,
  TimelineItemInput,
  TimelineUnit,
  Unit,
} from './types'
export {
  BOARD_LIMITS,
  BOARD_RULES,
  BOARD_RULES_TARGET,
  COLOR_RE,
  checkElement,
  EXCALIDRAW_FONT_FAMILIES,
  ELEMENT_ID_RE,
  ELEMENT_TYPES,
  type ElementProblem,
  type ElementProblemReason,
  type ElementType,
  FORBIDDEN_TYPES,
  isElementId,
  isElementType,
  isNoteColor,
  isSafeLink,
  isSem,
  isValidElement,
  LINK_SCHEMES,
  NOTE_COLOR_NAMES,
  newElementId,
  SEM_KINDS,
  semOf,
} from './rules'
export {
  BOARD_FONT_FAMILIES,
  bbox,
  type Box,
  byIndex,
  cryptoRng,
  FONT_FAMILY_BODY,
  FRAME_LABEL_H,
  isUntouched,
  LINE_HEIGHT,
  NOTE_COLORS,
  outerBox,
  type Rng,
  seededRng,
  topIndex,
} from './elements'
export {
  charCount,
  charEm,
  EMOJI_EM,
  estimateLine,
  graphemeEm,
  graphemes,
  lineWidth,
  type MeasureLine,
  type Wrapped,
  wrapText,
} from './measure'
export { FONT_SOURCES_SHA256 } from './font-metrics.generated'
export { BOARD_ICON_NAMES, ICON_SOURCE_VERSION, iconElements, iconStrokeCount, isIconName } from './icons'
export { BoardRequestError, type BoardRequestErrorCode, checkBoardRequest } from './request'
export { type LayoutOptions, type LayoutResult, layoutBoard, type PlacedUnit, SIZES } from './layout'
export { EDIT_OPS, type EditOp, type EditPlan, findFreeSpot, type OpReport, type Placement, planEdit } from './edit'
export { boundsOf, checkLayout, type LayoutProblem } from './check'
export {
  BOARD_TEXT_FENCE,
  BOARD_TEXT_NOTICE,
  type BoardOutline,
  type EdgeOut,
  escapeInline,
  type FlowOut,
  type NoteOut,
  outlineToText,
  readBoard,
  type SectionOut,
  type ShapeOut,
  type TimelineOut,
} from './read'
export { boundTextPosition, type SettleOptions, settleBoundTexts } from './bound'
export { boardKv, ELEMENTS_KEY, isElementLike, putElements, readElements, tombstone } from './yjs'
export {
  anchorElementId,
  BOARD_ANCHOR_VERSION,
  BOARD_POINT_LIMIT,
  type BoardCommentAnchor,
  type BoardThreadPlace,
  boardThreadPlace,
  isBoardAnchor,
  parseBoardAnchor,
} from './comment-anchor'
