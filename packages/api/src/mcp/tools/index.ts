// 道具の一覧（SPEC 7.1）。段1: 読む道具と、承認つきで共有を変える `set_sharing`。段2a（T2a-4）: 文書を作る・読む・直す
// （`doc_create`・`doc_read`・`doc_edit`）。T2a-13: 版の復元（`restore_version`。公開共有中は承認つき）。T2a-9: コメント
// （`list_comments`・`reply_comment`）。T2a-10: 質問のカード（`ask_user`）。T3a-4: ボードを作る・読む・直す
// （`board_create`・`board_read`・`board_edit`）。TL-3: スライド（`slides_create`・`slides_read`・`slides_edit`）。TP-3: ページ（`page_create`・`page_read`・`page_edit`）。TS-3: シート（`sheet_create`・`sheet_read`・`sheet_edit`）。T2b-2: 文書に画像を上げる（`upload_image`）。TD-6: 文書にファイルを上げる（`upload_file`）。T2b-7: メンションできる人を探す（`find_people`）。SPEC_projects v03 T1: 自分のスターを付ける・外す（`set_star`）。SPEC_projects v12 T6: プロジェクトの一覧・作る・項目を移す（`list_projects`・`project_create`・`move_artifact`）。順番は `tools/list` の並び。道具を足すときは、1ファイル足してここに1行足す。
// 名前の `STAGE1_TOOLS` は、使う所が多いので変えていない（中身は段2a の道具を含む）。

import type { ToolDefinition } from '../tool'
import { askUser } from './ask-user'
import { boardCreate } from './board-create'
import { boardEdit } from './board-edit'
import { boardRead } from './board-read'
import { docCreate } from './doc-create'
import { docEdit } from './doc-edit'
import { docRead } from './doc-read'
import { findPeople } from './find-people'
import { getArtifact } from './get-artifact'
import { getEvents } from './get-events'
import { getGuide } from './get-guide'
import { listArtifactsTool } from './list-artifacts'
import { listCommentsTool } from './list-comments'
import { listProjects } from './list-projects'
import { listVersions } from './list-versions'
import { moveArtifact } from './move-artifact'
import { pageCreate } from './page-create'
import { pageEdit } from './page-edit'
import { pageRead } from './page-read'
import { projectCreate } from './project-create'
import { replyCommentTool } from './reply-comment'
import { restoreVersionTool } from './restore-version'
import { setSharing } from './set-sharing'
import { setStar } from './set-star'
import { sheetCreate } from './sheet-create'
import { sheetEdit } from './sheet-edit'
import { sheetRead } from './sheet-read'
import { slidesCreate } from './slides-create'
import { slidesEdit } from './slides-edit'
import { slidesRead } from './slides-read'
import { uploadFile } from './upload-file'
import { uploadImage } from './upload-image'
import { whoami } from './whoami'

// biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
export const STAGE1_TOOLS: readonly ToolDefinition<any>[] = [
  whoami,
  getGuide,
  listArtifactsTool,
  getArtifact,
  listVersions,
  getEvents,
  setSharing,
  docCreate,
  docRead,
  docEdit,
  uploadImage,
  uploadFile,
  restoreVersionTool,
  boardCreate,
  boardRead,
  boardEdit,
  slidesCreate,
  slidesRead,
  slidesEdit,
  sheetCreate,
  sheetRead,
  sheetEdit,
  pageCreate,
  pageRead,
  pageEdit,
  listCommentsTool,
  replyCommentTool,
  askUser,
  findPeople,
  setStar,
  listProjects,
  projectCreate,
  moveArtifact,
]
