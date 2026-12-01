# 上の帯（文書・ボードの外枠）

T1-6b（SPEC 4.1、見本 U-C_04・05）。`ArtifactLayout` を router.tsx が `/d/:id`・`/b/:id` に付ける。

## 中の画面（T1-9）とのつなぎ方

`import { useArtifactFrame } from '@/shell/topbar'`（定義は `frame.tsx`）。

| 名前                           | 中身                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `artifact`, `me`, `role`       | 開いているもの（`GET /api/artifacts/:id`）、自分、役割（目安）                                                        |
| `mode`, `canEdit`              | 編集できる人が「閲覧する」を選ぶと `mode` は `view`、`canEdit` は false                                               |
| `reportStatus(status, retry?)` | `saved`・`saving`・`reconnecting`・`offline`・`save-failed` を帯に出す。`offline` は帯の下に「つなぎ直す」（`retry`） |
| `reportPeople(people)`         | 開いている人（人は丸、エージェントは四角）を帯に出す                                                                  |
| `applyTitle(title, metaRev?)`  | 部屋から届いた題の変更を帯に出す                                                                                      |
| `reload()`                     | 開いているものを読み直す（権限が変わったときなど）                                                                    |

外枠は部屋につながない。中の画面は、外枠が「読めた」ときだけ描かれる（見られないときは外枠が「この文書は見られません」を出す）。
