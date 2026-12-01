-- 書き換えない表（SPEC 5.2「版は書き換えない。復元も新しい版として足す」）。
-- Drizzle の表の定義にはトリガーを書けないので、手で書いた移行にしてある（drizzle-kit generate --custom）。
-- 版（versions）と監査の記録（audit_log）は、足すことと、文書・ボードごと消えること（CASCADE）だけができる。
CREATE TRIGGER `versions_no_update` BEFORE UPDATE ON `versions` BEGIN
	SELECT RAISE(ABORT, 'versions are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `audit_log_no_update` BEFORE UPDATE ON `audit_log` BEGIN
	SELECT RAISE(ABORT, 'audit_log is append-only');
END;
