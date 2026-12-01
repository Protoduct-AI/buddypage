// 本体の外（クラウド版。packages/cloud）が読んでよい、本体のものの全部（docs/SLOTS.md の 8章）。
// package.json の `exports` の "./slots" が、ここを指す。ほかの本体のファイルを、差し込む側のコード（テストでないもの）から
// 読むと、scripts/oss-boundary.test.ts が落とす。足すときは、SLOTS.md の 8章に書いてから。
//
// Worker そのもの（入口と Durable Object のクラス）は、`exports` の "./worker"（src/index.ts）。

export { installSlots } from './slots'
export type {
  BillingRedirect,
  BillingRefusal,
  BillingSlot,
  BillingSummary,
  AccountDeletionSlot,
  HoldNotice,
  LimitsSlot,
  LoginSlot,
  ModerationSlot,
  ReportResult,
  SlotConfigProblem,
  SlotConfigResult,
  SlotDeleteResult,
  SlotEmailResult,
  SignupGateSlot,
  TeamOrgSlot,
  TermsAcceptResult,
  TermsDocument,
  TermsSlot,
  TermsState,
  SlotIdentityResult,
  Slots,
} from './slots'
// 運営の画面（クラウド版の別の Worker。TK-4）が、Cloudflare Access の印を確かめる（本体と同じ確かめ方）。
export { checkAccessJwt } from './auth/access'
export type { AccessCheck, AccessVerifyConfig } from './auth/access'
// 運営の確認の印の頭（TK-4。公開リンクの画面の `#` の後ろに付ける）。
export { REVIEW_TOKEN_PREFIX } from './lib/moderation'
export { checkSecret, readSetting } from './auth/config'
export { bearerOf, hasAuthorizationHeader } from './auth/request'
export { b64urlDecode } from './lib/hmac'
export type { Identity } from './db/ensure-user'
export type { AppEnv, LoginProvider } from './types'
