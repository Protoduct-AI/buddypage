// @app/editor: 文書のエディターを、この1つのパッケージの裏に隠す。この入口はサーバーでも動く（DOM を使わない）。
// 部屋（workerd）と API が使う。画面のエディターは "@app/editor/browser"。
//
// ここからは Tiptap と ProseMirror の型を出さない。中身は、素の JSON（DocNode）、Markdown、Yjs で出し入れする。
export type { BlockKind, DocMark, DocNode, UnitKind } from './types'
export { BLOCK_TYPES, HEADING_LEVELS, MARK_TYPES, NODE_TYPES, SCHEMA_VERSION, UNIT_TYPES } from './schema'
export { ALLOWED_SCHEMES, MAX_URL_LENGTH, isSafeUrl } from './url'
export {
  ATTACHMENT_ID_RE,
  ATTACHMENT_NODE_TYPES,
  ATTACHMENT_SCHEME,
  CALLOUT_KINDS,
  type CalloutKind,
  CHIP_TYPES,
  DATE_SCHEME,
  GALLERY_MAX_COLUMNS,
  GALLERY_MIN_COLUMNS,
  galleryColumns,
  isAttachmentId,
  isCalloutKind,
  MAX_CAPTION,
  MAX_GALLERY_IMAGES,
  isChipDate,
  isFileName,
  isPersonId,
  LINK_REL,
  linkRenderAttrs,
  MAX_ALT,
  MAX_FILE_NAME,
  normalizeFileName,
  PERSON_ID_RE,
  PERSON_SCHEME,
} from './rules'
export { BLOCK_ID_RE, hash53, isBlockId, marker, newBlockId, splitMarked, stripMarkers, type MarkedPart } from './ids'
export {
  MarkdownError,
  markdownLosses,
  normalizeForMarkdown,
  parseMarkdown,
  serializeMarkdown,
  type SerializeOptions,
  toMarkedMarkdown,
  type MarkdownLoss,
  type ParseOptions,
  READ_NOTES,
  type ReadNote,
  type ReadNoteCounts,
} from './markdown'
export { lossesOf, markdownReadLosses, mergeLosses, readMarkdown, type MarkdownRead, type ReadLoss } from './read'
export {
  assignIds,
  attachmentRefsOf,
  blockKind,
  canonical,
  type FileBlockRef,
  fileBlocksOf,
  linkUrls,
  mentionedPeople,
  nodeId,
  stripIds,
  textOf,
  unitKind,
  withId,
} from './model'
export {
  docModel,
  scanIds,
  unsafeUrlsIn,
  type DocModel,
  type IdEntry,
  type IdScan,
  type Run,
  type UnitRef,
} from './yjs'
export {
  BODY_PREFIX,
  addTab,
  cleanTabTitle,
  getTitle,
  insertTab,
  isTabId,
  listTabs,
  MAX_TABS,
  moveTab,
  newTabId,
  removeTab,
  renameTab,
  setTitle,
  TAB_TITLE_MAX,
  tabIndex,
  TAB_ID_RE,
  tabBody,
  tabsArray,
  type TabInfo,
} from './tabs'
export {
  allowedChildren,
  allowsText,
  checkAttribute,
  checkMark,
  isMarkType,
  isNodeType,
  markBase,
  type ItemProblem,
  type ItemProblemReason,
} from './check'
export { MAX_DEPTH, validateBody, validateNodes, type Problem, type ProblemReason } from './validate'
export { COMMENT_ANCHOR_VERSION, isCommentAnchor, type CommentAnchor, type RelativePositionJson } from './anchor'
export {
  CHART_LIMITS,
  CHART_SIZE,
  CHART_TYPES,
  chartAlt,
  chartSvg,
  parseChart,
  parseNumber,
  type ChartData,
  type ChartDrawOptions,
  type ChartFailure,
  type ChartParse,
  type ChartPicture,
  type ChartTheme,
  type ChartType,
  type ChartWords,
} from './chart'
export { DIAGRAM_LANGUAGES, diagramKind, type DiagramKind } from './diagram-kind'
