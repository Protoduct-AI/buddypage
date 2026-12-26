# Glossary / 用語集

The words below are fixed per language for the UI, mail, the landing page and the docs (SPEC_i18n_v01 8.5).
Translate a term the same way everywhere. If a term is missing, add it here first (in a pull request), then use it.

画面・メール・紹介のページ・手引きで使う言葉を、言語ごとに1つに決めたもの。同じ言葉は、どこでも同じに訳す。
無い言葉は、先にここに足してから使う。

- Japanese and English are the source pair (written by the team). The eight other languages are **beta: machine translation, not checked by a person** (see CONTRIBUTING, "Translations").
- 日本語と英語が元。ほかの 8 つは、人の確かめの無い機械の訳（ベータ）。

## Register / 呼びかけ

| Language | Register         | Notes                                                                   |
| -------- | ---------------- | ----------------------------------------------------------------------- |
| ja       | です・ます       | 命令は「〜してください」                                                |
| en       | plain, direct    | "you"; sentence case for labels                                         |
| zh-Hans  | 您 (polite)      | 按钮用动词短语；句末用中文标点                                          |
| zh-Hant  | 您 (polite)      | 按鈕用動詞短語；句末用中文標點；臺灣用語                                |
| ko       | 합니다체 / -세요 | 버튼은 명사형 또는 「〜하기」                                           |
| es       | usted            | buttons: infinitive ("Guardar")                                         |
| fr       | vous             | buttons: infinitive ("Enregistrer"); espace insécable avant « ; : ! ? » |
| de       | Sie              | buttons: infinitive ("Speichern")                                       |
| pt-BR    | você             | buttons: infinitive ("Salvar")                                          |
| id       | Anda             | buttons: verb ("Simpan")                                                |

Keep `{placeholders}` and `{count, plural, …}` exactly. Never write the product name (it comes from `{product}`).
Do not add links, HTML, or words that are not in the English text.

## Things / もの

| ja                                   | en                 | zh-Hans  | zh-Hant  | ko         | es            | fr            | de               | pt-BR         | id          |
| ------------------------------------ | ------------------ | -------- | -------- | ---------- | ------------- | ------------- | ---------------- | ------------- | ----------- |
| 文書                                 | document           | 文档     | 文件     | 문서       | documento     | document      | Dokument         | documento     | dokumen     |
| ボード                               | whiteboard / board | 白板     | 白板     | 화이트보드 | pizarra       | tableau blanc | Whiteboard       | quadro branco | papan tulis |
| シート                               | sheet              | 表格     | 試算表   | 시트       | hoja          | feuille       | Tabelle          | planilha      | lembar      |
| スライド                             | slides             | 幻灯片   | 簡報     | 슬라이드   | diapositivas  | diapositives  | Folien           | slides        | slide       |
| ページ                               | page               | 页面     | 頁面     | 페이지     | página        | page          | Seite            | página        | halaman     |
| （作ったもの全般）                   | item (artifact)    | 内容     | 內容     | 항목       | elemento      | élément       | Element          | item          | item        |
| 一覧                                 | Home               | 主页     | 首頁     | 홈         | Inicio        | Accueil       | Start            | Início        | Beranda     |
| スター（自分用の印。前はピン留め）   | Starred / star     | 星标     | 星號     | 별표       | destacados    | favoris       | markiert (Stern) | com estrela   | berbintang  |
| プロジェクト（いちばん上のフォルダ） | project            | 项目     | 專案     | 프로젝트   | proyecto      | projet        | Projekt          | projeto       | proyek      |
| フォルダ                             | folder             | 文件夹   | 資料夾   | 폴더       | carpeta       | dossier       | Ordner           | pasta         | folder      |
| ごみ箱                               | Trash              | 回收站   | 垃圾桶   | 휴지통     | Papelera      | Corbeille     | Papierkorb       | Lixeira       | Sampah      |
| 版                                   | version            | 版本     | 版本     | 버전       | versión       | version       | Version          | versão        | versi       |
| 履歴                                 | history            | 历史记录 | 歷史紀錄 | 기록       | historial     | historique    | Verlauf          | histórico     | riwayat     |
| タブ                                 | tab                | 标签页   | 分頁     | 탭         | pestaña       | onglet        | Tab              | aba           | tab         |
| コメント                             | comment            | 评论     | 留言     | 댓글       | comentario    | commentaire   | Kommentar        | comentário    | komentar    |
| メンション                           | mention            | 提及     | 提及     | 멘션       | mención       | mention       | Erwähnung        | menção        | sebutan     |
| 書き出し                             | export             | 导出     | 匯出     | 내보내기   | exportar      | exporter      | exportieren      | exportar      | ekspor      |
| 取り込み                             | import             | 导入     | 匯入     | 가져오기   | importar      | importer      | importieren      | importar      | impor       |
| 設定                                 | Settings           | 设置     | 設定     | 설정       | Configuración | Paramètres    | Einstellungen    | Configurações | Pengaturan  |
| 知らせ（通知）                       | notification       | 通知     | 通知     | 알림       | notificación  | notification  | Benachrichtigung | notificação   | notifikasi  |

## Callout kinds / 囲みの種類

Names of the five callout kinds in documents (shown to the reader; the document keeps only `note`, `tip`, … ). TE-4.

| ja     | en        | zh-Hans | zh-Hant | ko     | es          | fr            | de         | pt-BR      | id         |
| ------ | --------- | ------- | ------- | ------ | ----------- | ------------- | ---------- | ---------- | ---------- |
| 囲み   | callout   | 标注    | 標註    | 콜아웃 | aviso       | encadré       | Hinweisbox | destaque   | sorotan    |
| メモ   | Note      | 备注    | 備註    | 참고   | Nota        | Remarque      | Hinweis    | Nota       | Catatan    |
| ヒント | Tip       | 提示    | 提示    | 팁     | Consejo     | Astuce        | Tipp       | Dica       | Tips       |
| 重要   | Important | 重要    | 重要    | 중요   | Importante  | Important     | Wichtig    | Importante | Penting    |
| 警告   | Warning   | 警告    | 警告    | 경고   | Advertencia | Avertissement | Warnung    | Aviso      | Peringatan |
| 注意   | Caution   | 小心    | 小心    | 주의   | Precaución  | Attention     | Vorsicht   | Cuidado    | Hati-hati  |

## People and access / 人と権限

| ja                         | en                   | zh-Hans         | zh-Hant          | ko                    | es                             | fr                            | de                       | pt-BR                      | id                          |
| -------------------------- | -------------------- | --------------- | ---------------- | --------------------- | ------------------------------ | ----------------------------- | ------------------------ | -------------------------- | --------------------------- |
| 組織                       | organization         | 组织            | 組織             | 조직                  | organización                   | organisation                  | Organisation             | organização                | organisasi                  |
| オーナー                   | owner                | 所有者          | 擁有者           | 소유자                | propietario                    | propriétaire                  | Inhaber                  | proprietário               | pemilik                     |
| 管理者                     | admin                | 管理员          | 管理員           | 관리자                | administrador                  | administrateur                | Administrator            | administrador              | admin                       |
| メンバー                   | member               | 成员            | 成員             | 멤버                  | miembro                        | membre                        | Mitglied                 | membro                     | anggota                     |
| ゲスト                     | guest                | 访客            | 訪客             | 게스트                | invitado                       | invité                        | Gast                     | convidado                  | tamu                        |
| 閲覧のみ / 見られる        | can view / view only | 可查看 / 仅查看 | 可檢視 / 僅檢視  | 보기 가능 / 보기 전용 | puede ver / solo lectura       | lecture / lecture seule       | Lesen / nur Lesen        | pode ver / somente leitura | dapat melihat / hanya lihat |
| コメントできる             | can comment          | 可评论          | 可留言           | 댓글 가능             | puede comentar                 | peut commenter                | Kommentieren             | pode comentar              | dapat berkomentar           |
| 編集できる                 | can edit             | 可编辑          | 可編輯           | 편집 가능             | puede editar                   | peut modifier                 | Bearbeiten               | pode editar                | dapat mengedit              |
| 共有                       | share                | 共享            | 共用             | 공유                  | compartir                      | partager                      | teilen                   | compartilhar               | bagikan                     |
| 公開リンク                 | public link          | 公开链接        | 公開連結         | 공개 링크             | enlace público                 | lien public                   | öffentlicher Link        | link público               | tautan publik               |
| 招待                       | invitation / invite  | 邀请            | 邀請             | 초대                  | invitación / invitar           | invitation / inviter          | Einladung / einladen     | convite / convidar         | undangan / undang           |
| エージェント               | agent                | 智能体          | 代理程式         | 에이전트              | agente                         | agent                         | Agent                    | agente                     | agen                        |
| つないだエージェント       | connected agent      | 已连接的智能体  | 已連結的代理程式 | 연결된 에이전트       | agente conectado               | agent connecté                | verbundener Agent        | agente conectado           | agen yang terhubung         |
| API キー                   | API key              | API 密钥        | API 金鑰         | API 키                | clave de API                   | clé API                       | API-Schlüssel            | chave de API               | kunci API                   |
| 承認                       | approval / approve   | 审批 / 批准     | 核准 / 核准      | 승인 / 승인하기       | aprobación / aprobar           | approbation / approuver       | Genehmigung / genehmigen | aprovação / aprovar        | persetujuan / setujui       |
| 却下                       | reject               | 拒绝            | 拒絕             | 거절                  | rechazar                       | refuser                       | ablehnen                 | rejeitar                   | tolak                       |
| 許可する（OAuth）          | allow                | 允许            | 允許             | 허용                  | permitir                       | autoriser                     | erlauben                 | permitir                   | izinkan                     |
| 拒否する（OAuth）          | deny                 | 拒绝            | 拒絕             | 거부                  | denegar                        | refuser                       | ablehnen                 | negar                      | tolak                       |
| 取り消す（鍵を無効にする） | revoke (a key)       | 吊销            | 撤銷             | 폐기                  | revocar                        | révoquer                      | widerrufen               | revogar                    | cabut                       |
| 取り消す（許可・つなぎを） | revoke (access)      | 撤回            | 撤回             | 철회                  | revocar                        | révoquer                      | widerrufen               | revogar                    | cabut                       |
| キャンセル（窓を閉じる）   | cancel               | 取消            | 取消             | 취소                  | cancelar                       | annuler                       | abbrechen                | cancelar                   | batal                       |
| 取り消す（操作を元に戻す） | undo                 | 撤销            | 復原             | 실행 취소             | deshacer                       | défaire (redo: rétablir)      | rückgängig machen        | desfazer                   | urungkan                    |
| ログイン / ログアウト      | sign in / sign out   | 登录 / 退出登录 | 登入 / 登出      | 로그인 / 로그아웃     | iniciar sesión / cerrar sesión | se connecter / se déconnecter | anmelden / abmelden      | entrar / sair da conta     | masuk / keluar akun         |

## Visibility and switches / 公開の範囲・切り替え

| ja                         | en                           | zh-Hans          | zh-Hant          | ko                      | es                              | fr                                 | de                             | pt-BR                       | id                             |
| -------------------------- | ---------------------------- | ---------------- | ---------------- | ----------------------- | ------------------------------- | ---------------------------------- | ------------------------------ | --------------------------- | ------------------------------ |
| 非公開                     | private                      | 私密             | 私人             | 비공개                  | privado                         | privé                              | privat                         | privado                     | pribadi                        |
| 指名した人だけ             | only people added            | 仅限已添加的人   | 僅限已新增的人   | 추가한 사람만           | solo las personas añadidas      | uniquement les personnes ajoutées  | nur hinzugefügte Personen      | somente pessoas adicionadas | hanya orang yang ditambahkan   |
| 組織の全員                 | everyone in the organization | 组织内所有人     | 組織內所有人     | 조직의 모든 사람        | todos en la organización        | tous les membres de l'organisation | alle in der Organisation       | todos na organização        | semua orang di organisasi      |
| リンクを知っている人       | anyone with the link         | 知道链接的任何人 | 知道連結的任何人 | 링크가 있는 모든 사용자 | cualquier persona con el enlace | toute personne disposant du lien   | alle mit dem Link              | qualquer pessoa com o link  | siapa pun yang memiliki tautan |
| 公開リンクを止める         | turn off the public link     | 关闭公开链接     | 關閉公開連結     | 공개 링크 끄기          | desactivar el enlace público    | désactiver le lien public          | öffentlichen Link deaktivieren | desativar o link público    | nonaktifkan tautan publik      |
| 有効 / 無効（オン / オフ） | on / off                     | 开启 / 关闭      | 開啟 / 關閉      | 켜짐 / 꺼짐             | activado / desactivado          | activé / désactivé                 | an / aus                       | ativado / desativado        | aktif / nonaktif               |
| 止める（決まりの切り替え） | turn off                     | 关闭             | 關閉             | 끄기                    | desactivar                      | désactiver                         | deaktivieren                   | desativar                   | nonaktifkan                    |

## Deleting and money / 消す・お金

These are heavy words (SPEC 8.5). Keep the difference between "move to trash", "delete permanently", "remove from organization", "revoke", "undo" and "cancel". Never use the same word for two of them on one screen (e.g. ko 취소 is only "cancel"; zh-Hans 撤销 is only "undo"; pt-BR "sair" alone is never "leave the organization"; fr "annuler" is only "cancel", undo is "défaire"; id "keluarkan" (remove someone) is always written as "keluarkan dari organisasi" and "keluar" (leave) as "keluar dari organisasi", never bare, and "hapus" stays "delete").

| ja                                   | en                             | zh-Hans    | zh-Hant    | ko                 | es                                   | fr                           | de                            | pt-BR                               | id                         |
| ------------------------------------ | ------------------------------ | ---------- | ---------- | ------------------ | ------------------------------------ | ---------------------------- | ----------------------------- | ----------------------------------- | -------------------------- |
| ごみ箱に入れる                       | move to Trash                  | 移到回收站 | 移到垃圾桶 | 휴지통으로 이동    | mover a la papelera                  | placer dans la corbeille     | in den Papierkorb verschieben | mover para a lixeira                | pindahkan ke sampah        |
| 元に戻す（ごみ箱から）               | restore                        | 恢复       | 還原       | 복원               | restaurar                            | restaurer                    | wiederherstellen              | restaurar                           | pulihkan                   |
| 完全に消す                           | delete permanently             | 永久删除   | 永久刪除   | 영구 삭제          | eliminar definitivamente             | supprimer définitivement     | endgültig löschen             | excluir permanentemente             | hapus permanen             |
| 削除                                 | delete                         | 删除       | 刪除       | 삭제               | eliminar                             | supprimer                    | löschen                       | excluir                             | hapus                      |
| 外す（組織から）                     | remove (from the organization) | 移除       | 移除       | 제거               | quitar                               | retirer                      | entfernen                     | remover                             | keluarkan dari organisasi  |
| 退会                                 | delete account                 | 注销账户   | 刪除帳戶   | 회원 탈퇴          | eliminar la cuenta                   | supprimer le compte          | Konto löschen                 | excluir a conta                     | hapus akun                 |
| 抜ける（組織から。いつも目的語つき） | leave (the organization)       | 退出组织   | 退出組織   | 조직 나가기        | salir de la organización             | quitter l'organisation       | Organisation verlassen        | sair da organização                 | keluar dari organisasi     |
| 渡す（オーナーを）                   | hand over                      | 移交       | 移交       | 넘기기             | transferir                           | transférer                   | übertragen                    | transferir                          | serahkan                   |
| プラン                               | plan                           | 套餐       | 方案       | 요금제             | plan                                 | forfait                      | Tarif                         | plano                               | paket                      |
| 請求                                 | billing                        | 账单       | 帳單       | 결제               | facturación                          | facturation                  | Abrechnung                    | cobrança                            | penagihan                  |
| 使用量                               | usage                          | 用量       | 用量       | 사용량             | uso                                  | utilisation                  | Nutzung                       | uso                                 | penggunaan                 |
| 上限                                 | limit                          | 上限       | 上限       | 한도               | límite                               | limite                       | Limit                         | limite                              | batas                      |
| 利用規約                             | Terms of Service               | 服务条款   | 服務條款   | 이용약관           | Términos del servicio                | Conditions d'utilisation     | Nutzungsbedingungen           | Termos de Serviço                   | Ketentuan Layanan          |
| プライバシーポリシー                 | Privacy Policy                 | 隐私政策   | 隱私權政策 | 개인정보 처리방침  | Política de privacidad               | Politique de confidentialité | Datenschutzerklärung          | Política de Privacidade             | Kebijakan Privasi          |
| 同意する                             | agree                          | 同意       | 同意       | 동의               | aceptar                              | accepter                     | zustimmen                     | concordar                           | setuju                     |
| 日本円、税込み                       | Japanese yen, tax included     | 日元，含税 | 日圓，含稅 | 일본 엔, 세금 포함 | yenes japoneses, impuestos incluidos | yens japonais, TTC           | japanische Yen, inkl. Steuer  | ienes japoneses, impostos incluídos | yen Jepang, termasuk pajak |

## Words kept as they are / 訳さない言葉

`{product}`, MCP, OAuth, API, URL, CSV, PDF, Markdown, Word, PNG, JPEG, Cloudflare, GitHub, Excalidraw, keyboard keys (Enter, Esc, Shift), formula function names (SUM, IF), A1-style cell addresses.
