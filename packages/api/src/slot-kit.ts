// 本体の外（クラウド版。packages/cloud）が読んでよい、本体のものの全部（docs/SLOTS.md の 8章）。
// package.json の `exports` の "./slots" が、ここを指す。ほかの本体のファイルを、差し込む側のコード（テストでないもの）から
// 読むと、scripts/oss-boundary.test.ts が落とす。足すときは、SLOTS.md の 8章に書いてから。
//
// Worker そのもの（入口と Durable Object のクラス）は、`exports` の "./worker"（src/index.ts）。

export { installSlots } from './slots'
export type {
  AlertMail,
  AlertMailState,
  AlertSendResult,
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
  SlotProfile,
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
// 運営あての知らせの宛先（`OPS_ALERT_TO`）の形の確かめ（本体のメールと同じ形。SPEC_open_abuse_v01 の 9.1）。
// 招待メールの上限の設定（TU-3）。出す前の確かめ（packages/cloud/scripts/release.ts。TU-4）が、本体と同じ読み方で読む。
export { isEmailShape, readMailCaps } from './mail/config'
export { bearerOf, hasAuthorizationHeader } from './auth/request'
export { b64urlDecode } from './lib/hmac'
export type { Identity } from './db/ensure-user'
export type { AppEnv, LoginProvider } from './types'
