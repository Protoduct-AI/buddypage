// 置き場（プロジェクトとその中のフォルダ。SPEC_projects 4.2、4.3）を、フォルダの一覧から組み立てる。
// フォルダの一覧（`GET /api/folders`）に無い置き場は、名前もリンクも作らない（6章の「既知で、許すこと」。見えない置き場の ID は
// 項目の `folderId` に載ってくることがある）。順は、一覧の順（サーバーが名前の順に返す）のまま。
import type { Folder } from './api'

/** 左のメニューと移すダイアログに出す、いちばん上のフォルダ（プロジェクト）か。 */
export function isListedProject(folder: Folder): boolean {
  if (folder.parentId !== null) return false
  // ほかの組織のプロジェクト（ゲスト）と、メンバーでない組織の管理者にだけ届く「管理の人が居ない」行は T4b で出す。
  if (folder.org) return false
  if (folder.project?.needsManager && folder.project.role === null) return false
  return true
}

/**
 * 切り替えが `off` の間に、左のメニューと移すダイアログに並べるフォルダ（全部の段を平らに。T4a の前の並び。10章の表）。
 * ほかの組織の行と、メンバーでない組織の管理者にだけ届く行（どちらも `on` の部品のためのもの）は除く。
 */
export function flatFoldersOf(folders: readonly Folder[]): Folder[] {
  return folders.filter((folder) => !folder.org && !(folder.project?.needsManager && folder.project.role === null))
}

/** 左のメニューに並べるプロジェクト（今の組織のもの）。 */
export function projectsOf(folders: readonly Folder[]): Folder[] {
  return folders.filter(isListedProject)
}

/** ほかの組織の、ゲストとして入っている共有のプロジェクト（いちばん上だけ。`guestOrgs` の行。T4b-1）。 */
export function guestProjectsOf(folders: readonly Folder[]): Folder[] {
  return folders.filter((folder) => folder.parentId === null && folder.org !== undefined)
}

/** メンバーでない組織の管理者にだけ届く、管理の人が居ない共有のプロジェクト（T4b-1。「管理の人を決める」へ）。 */
export function unmanagedProjectsOf(folders: readonly Folder[]): Folder[] {
  return folders.filter((folder) => folder.parentId === null && !folder.org && isUnmanagedRow(folder))
}

/** 管理の人を決められるだけの行（自分はメンバーでない。中は開けない）。 */
export function isUnmanagedRow(folder: Folder): boolean {
  return folder.project?.needsManager === true && folder.project.role === null
}

/**
 * いちばん上から、そのフォルダまでの並び（最後が自分）。一覧に無い ID なら空。
 * 親が一覧に無ければ、そこで止める（見えない親の名前は出さない）。いちばん上まで届いたかは、先頭の `parentId` で分かる。
 */
export function chainOf(folders: readonly Folder[], folderId: string | null | undefined): Folder[] {
  if (!folderId) return []
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const chain: Folder[] = []
  const seen = new Set<string>()
  let at = byId.get(folderId)
  while (at && !seen.has(at.id)) {
    seen.add(at.id)
    chain.unshift(at)
    at = at.parentId === null ? undefined : byId.get(at.parentId)
  }
  return chain
}

/** そのフォルダが入っているプロジェクト（左のメニューに出るもの）。一覧に無い・途中が見えないときは null。 */
export function projectOf(folders: readonly Folder[], folderId: string | null | undefined): Folder | null {
  const top = chainOf(folders, folderId)[0]
  return top && isListedProject(top) ? top : null
}

/** すぐ下のフォルダ（一覧の順）。 */
export function childrenOf(folders: readonly Folder[], folderId: string): Folder[] {
  return folders.filter((folder) => folder.parentId === folderId)
}

export interface TreeRow {
  folder: Folder
  /** 0 がプロジェクト。 */
  depth: number
}

/** 移すダイアログの段: プロジェクトと、その下のフォルダを、上から順に（字下げの深さつき）。親の見えないフォルダは出さない。 */
export function folderTree(folders: readonly Folder[], orgId: string | null): TreeRow[] {
  const rows: TreeRow[] = []
  const seen = new Set<string>()
  const walk = (folder: Folder, depth: number) => {
    if (seen.has(folder.id)) return
    seen.add(folder.id)
    rows.push({ folder, depth })
    for (const child of childrenOf(folders, folder.id)) walk(child, depth + 1)
  }
  for (const top of folders) {
    if (!isListedProject(top)) continue
    if (orgId !== null && top.orgId !== orgId) continue
    walk(top, 0)
  }
  return rows
}
