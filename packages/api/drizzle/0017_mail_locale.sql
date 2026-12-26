ALTER TABLE `mail_outbox` ADD `locale_v2` text;--> statement-breakpoint
-- 出す前からいる人は、メールの言語が空なら日本語で読んでいた（前の既定）。空のままだと英語に変わるので、ここで日本語を入れる
-- （SPEC_i18n_v01 4.5 M2。TI-5 のレビュー (b)。これより後に来た人は、空なら英語）。
UPDATE `users` SET `preferences` = json_set(coalesce(`preferences`, '{}'), '$.mailLocale', 'ja') WHERE json_extract(`preferences`, '$.mailLocale') IS NULL;
