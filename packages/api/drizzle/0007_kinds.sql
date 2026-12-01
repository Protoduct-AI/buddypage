-- 種類（sheet・slides）を足す（TC-1。SPEC v07 3章の TC-1、3b 章の V1）。**手で書いた。表を作り直さない。**
-- `drizzle-kit generate` は、CHECK を変えるために `artifacts` を作り直す SQL（DROP TABLE と RENAME）を出す。D1 では外部キーを
-- 切れず（PRAGMA foreign_keys を変えられない）、defer_foreign_keys は ON DELETE CASCADE を止めない。`artifacts` を落とすと、
-- 版・共有・コメントなど10の表の子の行が、失敗せずに消える。だから、新しい列 `kind_v2` を足して、そちらを正にする。
-- `meta/0007_snapshot.json` は drizzle-kit が作った写し（schema.ts と同じ形。次の移行を作るときに比べる）。
--
-- 1. 列を足す。既定の 'doc' で全部の行が埋まり、CHECK も通る（SQLite は ADD COLUMN の CHECK を今の行で確かめる）。
ALTER TABLE `artifacts` ADD `kind_v2` text DEFAULT 'doc' NOT NULL CONSTRAINT "artifacts_kind_v2_chk" CHECK("kind_v2" IN ('doc', 'board', 'page', 'sheet', 'slides'));--> statement-breakpoint
-- 2. 今の行の種類を写す（古い列は doc・board・page だけ）。sheet・slides の行には触らない（古い列は 'page' なので、写すと
--    種類を失う。この文だけを流し直しても壊さないため）。同じ値の行にも触らない。
UPDATE `artifacts` SET `kind_v2` = `kind` WHERE `kind_v2` <> `kind` AND `kind_v2` NOT IN ('sheet', 'slides');--> statement-breakpoint
-- 3. 2つの列が食い違う行を作らせない（INSERT・UPDATE）。古い列 = 新しい列（sheet・slides は 'page'）。
--    例外は、新しい列が既定の 'doc' のまま、古い列だけが doc 以外の行（古いコード・新しい列を知らない INSERT）。
--    これは断らずに、すぐ下の引き金が、新しい列を古い列に合わせる（古いコードに戻したときに作ったボードが、新しいコードで
--    文書として開かれないため）。仕組みの限り: kind_v2 = 'doc' と kind = 'board' を両方書いた INSERT も、古いコードの INSERT と
--    見分けられないので、ボードになる。古い列だけの INSERT の `RETURNING kind_v2` は 'doc' を返す（AFTER の引き金の前の値。
--    今のコードは RETURNING で種類を読まない）。`INSERT OR REPLACE` は守りの外（行を消して足し直すので種類を変えられるが、
--    子の行も CASCADE で消える）。artifacts に OR REPLACE を使う所は無い。
CREATE TRIGGER IF NOT EXISTS `artifacts_kind_pair_insert` BEFORE INSERT ON `artifacts`
WHEN NEW.`kind_v2` <> 'doc' AND NEW.`kind` <> (CASE WHEN NEW.`kind_v2` IN ('sheet', 'slides') THEN 'page' ELSE NEW.`kind_v2` END)
BEGIN
	SELECT RAISE(ABORT, 'artifacts.kind must match kind_v2');
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `artifacts_kind_from_legacy` AFTER INSERT ON `artifacts`
WHEN NEW.`kind_v2` = 'doc' AND NEW.`kind` <> 'doc'
BEGIN
	UPDATE `artifacts` SET `kind_v2` = NEW.`kind` WHERE `id` = NEW.`id`;
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `artifacts_kind_pair_update` BEFORE UPDATE OF `kind`, `kind_v2` ON `artifacts`
WHEN NEW.`kind` <> (CASE WHEN NEW.`kind_v2` IN ('sheet', 'slides') THEN 'page' ELSE NEW.`kind_v2` END)
BEGIN
	SELECT RAISE(ABORT, 'artifacts.kind must match kind_v2');
END;--> statement-breakpoint
-- 4. 種類は変えない（部屋も「変わらない値」として覚える）。2つの列を一緒に変える UPDATE でも、文書の中身を sheet として
--    読ませない。例外は、上の引き金 `artifacts_kind_from_legacy` が、古い列だけで足した行の新しい列を合わせる1回だけ。
CREATE TRIGGER IF NOT EXISTS `artifacts_kind_fixed` BEFORE UPDATE OF `kind`, `kind_v2` ON `artifacts`
WHEN NEW.`kind_v2` <> OLD.`kind_v2` AND NOT (OLD.`kind_v2` = 'doc' AND OLD.`kind` <> 'doc' AND NEW.`kind_v2` = OLD.`kind`)
BEGIN
	SELECT RAISE(ABORT, 'artifacts kind cannot change');
END;
