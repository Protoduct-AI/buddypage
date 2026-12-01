-- TC-1 の移行（0007）の前後を比べるための、0006 までの形に入れる行（全部の表に1行以上）。作り物の値だけ（実在の人や鍵は無い）。
-- 使う所: src/db/kinds-migration.test.ts（bun の SQLite）と test/workerd/kinds-migration.test.ts（本物の手元の D1。
-- `wrangler d1 execute --local --file`）。種類は doc・board・page、複製元（copied_from）、ごみ箱、外部キーの子を持つ。
INSERT INTO users (id, login_provider, external_id, email, name, created_at, updated_at) VALUES ('u-owner','access','ext-owner','owner@example.test','Owner',1000,1000),('u-member','access','ext-member','member@example.test','Member',1000,1000),('u-guest','clerk','ext-guest',NULL,'Guest',1000,1000);
INSERT INTO orgs (id, kind, name, personal_owner_id, external_sharing_enabled, created_at, updated_at) VALUES ('o-inst','instance','Instance',NULL,1,1000,1000),('o-pers','personal','Owner personal','u-owner',0,1000,1000);
INSERT INTO org_members (org_id, user_id, role, created_at) VALUES ('o-inst','u-owner','owner',1000),('o-inst','u-member','member',1000),('o-inst','u-guest','guest',1000);
INSERT INTO folders (id, org_id, name, parent_id, created_by, created_at, updated_at) VALUES ('f-1','o-inst','Folder',NULL,'u-owner',1000,1000),('f-2','o-inst','Child','f-1','u-owner',1000,1000);
INSERT INTO artifacts (id, org_id, owner_id, kind, title, folder_id, meta_rev, current_version, copied_from_artifact_id, copied_from_version, created_at, updated_at, deleted_at, deleted_by, purge_progress, last_edited_at, last_editor_via, last_editor_user_id, last_editor_credential_id, last_editor_requested_by) VALUES
('a-doc','o-inst','u-owner','doc','Doc','f-1',2,2,NULL,NULL,1000,2000,NULL,NULL,NULL,2000,'session','u-owner',NULL,NULL),
('a-board','o-inst','u-owner','board','Board',NULL,1,1,NULL,NULL,1000,2000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
('a-page','o-inst','u-member','page','Page',NULL,0,0,NULL,NULL,1000,1000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
('a-doc-copy','o-inst','u-member','doc','Doc copy','f-2',0,1,'a-doc',1,3000,3000,NULL,NULL,NULL,3000,'api_key','u-member','k-1','u-member'),
('a-board-copy','o-pers','u-owner','board','Board copy',NULL,0,1,'a-board',1,3000,3000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
('a-trash','o-inst','u-owner','doc','Trashed',NULL,1,0,'a-doc',NULL,1000,4000,4000,'u-owner','{"version":1,"attachment":null,"done":false}',NULL,NULL,NULL,NULL,NULL);
INSERT INTO versions (artifact_id, version_no, rev, content_format, storage_key, content_hash, size_bytes, actor_via, actor_user_id, actor_credential_id, requested_by, trigger, restored_from, created_at, title) VALUES
('a-doc',1,3,'yjs-update-v1','v/a-doc/1','1111111111111111111111111111111111111111111111111111111111111111',10,'session','u-owner',NULL,NULL,'auto',NULL,1500,'Doc'),
('a-doc',2,5,'yjs-update-v1','v/a-doc/2','2222222222222222222222222222222222222222222222222222222222222222',12,'api_key','u-owner','k-1','u-owner','restore',1,2000,NULL),
('a-board',1,1,'yjs-update-v1','v/a-board/1','3333333333333333333333333333333333333333333333333333333333333333',8,'system',NULL,NULL,NULL,'share',NULL,1500,'Board'),
('a-doc-copy',1,0,'yjs-update-v1','v/a-doc-copy/1','1111111111111111111111111111111111111111111111111111111111111111',10,'session','u-member',NULL,NULL,'manual',NULL,3000,'Doc copy'),
('a-board-copy',1,0,'yjs-update-v1','v/a-board-copy/1','3333333333333333333333333333333333333333333333333333333333333333',8,'session','u-owner',NULL,NULL,'manual',NULL,3000,'Board copy');
INSERT INTO attachments (id, artifact_id, version_no, content_hash, media_type, size_bytes, file_name, created_by, created_at) VALUES ('at-1','a-doc',1,'4444444444444444444444444444444444444444444444444444444444444444','image/png',100,'a.png','u-owner',1500),('at-2','a-doc',NULL,'5555555555555555555555555555555555555555555555555555555555555555','image/jpeg',200,NULL,'u-owner',1600);
INSERT INTO pins (user_id, artifact_id, created_at) VALUES ('u-owner','a-doc',1000),('u-member','a-board',1000);
INSERT INTO shares (id, artifact_id, subject_type, subject_id, role, pinned_version, expires_at, revoked_at, revoked_by, link_token_hash, created_by, created_at, updated_at) VALUES
('s-1','a-doc','user','u-member','editor',NULL,NULL,NULL,NULL,NULL,'u-owner',1000,1000),
('s-2','a-doc','link',NULL,'viewer',2,NULL,NULL,NULL,'6666666666666666666666666666666666666666666666666666666666666666','u-owner',1000,1000),
('s-3','a-board','org','o-inst','commenter',NULL,9000,NULL,NULL,NULL,'u-owner',1000,1000),
('s-4','a-page','user','u-guest','viewer',NULL,NULL,1500,'u-member',NULL,'u-member',1000,1500);
INSERT INTO comment_threads (id, artifact_id, anchor, tab_id, block_id, quote, status, resolved_by, resolved_at, actor_via, actor_user_id, actor_credential_id, requested_by, created_at, updated_at) VALUES
('t-1','a-doc','{"from":0}','tab-1','blk-1','quote','open',NULL,NULL,'session','u-owner',NULL,NULL,1000,1000),
('t-2','a-board',NULL,NULL,NULL,NULL,'resolved','u-owner',2000,'oauth','u-owner','g-1','u-owner',1000,2000);
INSERT INTO comments (id, thread_id, actor_via, actor_user_id, actor_credential_id, requested_by, body, created_at) VALUES ('c-1','t-1','session','u-owner',NULL,NULL,'hello',1000),('c-2','t-1','api_key','u-member','k-1','u-member','reply',1100),('c-3','t-2','session','u-member',NULL,NULL,'board note',1200);
INSERT INTO comment_reactions (comment_id, user_id, emoji, created_at) VALUES ('c-1','u-member','👍',1100),('c-3','u-owner','🎉',1300);
INSERT INTO approvals (id, artifact_id, actor_via, actor_user_id, actor_credential_id, requested_by, action, change, change_hash, base_meta_rev, base_block_revs, status, expires_at, decided_by, decided_at, consumed_at, created_at) VALUES
('ap-1','a-doc','api_key','u-owner','k-1','u-owner','doc.edit','{"ops":[]}','7777777777777777777777777777777777777777777777777777777777777777',2,'{}','pending',9000,NULL,NULL,NULL,1000),
('ap-2','a-board','oauth','u-owner','g-1',NULL,'doc.edit','{}','8888888888888888888888888888888888888888888888888888888888888888',1,NULL,'approved',9000,'u-owner',1500,1600,1000);
INSERT INTO questions (id, artifact_id, actor_via, actor_user_id, actor_credential_id, requested_by, prompt, options, allow_other, status, answer_index, answer_text, answered_by, answered_at, expires_at, idem_hash, request_hash, created_at) VALUES
('q-1','a-doc','api_key','u-owner','k-1','u-owner','Which?','["A","B"]',0,'pending',NULL,NULL,NULL,NULL,9000,'9999999999999999999999999999999999999999999999999999999999999999','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1000);
INSERT INTO notifications (id, recipient_id, type, actor_user_id, artifact_id, thread_id, comment_id, snippet, read_at, created_at, approval_id, question_id) VALUES
('n-1','u-owner','comment.created','u-member','a-doc','t-1','c-2','reply',NULL,1100,NULL,NULL),
('n-2','u-owner','approval.requested',NULL,'a-doc',NULL,NULL,NULL,NULL,1000,'ap-1',NULL),
('n-3','u-owner','question.asked',NULL,'a-doc',NULL,NULL,NULL,NULL,1000,NULL,'q-1'),
('n-4','u-member','share.created','u-owner','a-board',NULL,NULL,NULL,1500,1000,NULL,NULL);
INSERT INTO events (artifact_id, seq, type, payload, actor_via, actor_user_id, actor_credential_id, requested_by, created_at) VALUES
('a-doc',1,'doc.edited','{"rev":3}','session','u-owner',NULL,NULL,1500),('a-doc',2,'doc.edited','{"rev":5}','api_key','u-owner','k-1','u-owner',2000),('a-board',1,'board.edited','{}','system',NULL,NULL,NULL,1500);
INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, expires_at, created_at) VALUES ('k-1','u-owner','key','bp_abcd','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','["artifacts:read"]',99999,1000);
INSERT INTO oauth_consents (handle_hash, browser_cookie, browser_value_hash, user_id, login_provider, org_id, client_id, shown_scopes, authorize_url, expires_at, created_at) VALUES ('cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc','cookie','dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd','u-owner','access','o-inst','client-1','[]','https://example.test/authorize',9000,1000);
INSERT INTO oauth_grants (id, user_id, org_id, client_id, client_name, scopes, resource, redirect_uri, created_at, expires_at) VALUES ('g-1','u-owner','o-inst','client-1','Client','["artifacts:read"]','https://example.test/mcp','https://client.example.test/cb',1000,99999);
INSERT INTO oauth_auth_codes (code_hash, grant_id, expires_at, created_at) VALUES ('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee','g-1',2000,1000);
INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at, created_at) VALUES ('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff','g-1',2000,1000);
INSERT INTO oauth_refresh_tokens (token_hash, grant_id, generation, state, created_at) VALUES ('0000000000000000000000000000000000000000000000000000000000000001','g-1',1,'current',1000);
INSERT INTO room_outbox (id, artifact_id, kind, payload, attempts, next_attempt_at, created_at) VALUES ('ob-1','a-doc','notice','{}',0,1000,1000),('ob-2','a-board','notice',NULL,2,1500,1000);
INSERT INTO idempotency_keys (user_id, operation, key, request_hash, response_status, response_body, created_at, expires_at) VALUES ('u-owner','artifact.create','idem-1',NULL,201,'{"id":"a-doc"}',1000,99999);
INSERT INTO audit_log (id, org_id, actor_via, actor_user_id, actor_credential_id, requested_by, action, target_type, target_id, artifact_id, detail, created_at) VALUES
('al-1','o-inst','session','u-owner',NULL,NULL,'artifact.create','artifact','a-doc','a-doc',NULL,1000),('al-2',NULL,'system',NULL,NULL,NULL,'room.damaged','artifact','a-board','a-board','{"n":1}',1500);
