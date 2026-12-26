<!-- i18n: source=docs/limits.md sha256=e6633822402e machine=no -->
# Limits and known behaviour

日本語: [`docs/limits.md`](../limits.md)

The limits of BuddyPage 0.3, per kind. Numbers are the current version's limits (they may change).

## General

- Tested browsers: Chromium and Firefox. **Safari and phones are not tested.** Screen readers are not tested either.
- One room (one document, board, …) holds up to 5 MiB of storage, 1 MiB per message, and 150,000 internal structures. At 80% the app warns
  that it is nearly full; when full, it can no longer be written (it can still be read, and a copy can continue; a copy starts with the
  current content only and does not carry the history).
- Boards, sheets and slides can be compacted: the edit history is dropped and only the current content is kept (people who can edit;
  past 80% it also happens automatically when nobody is writing; the earlier content stays in Versions and can be restored). What people
  type while it happens is re-applied per cell or element. **Not re-applied**: inserting or deleting sheet rows and columns, adding,
  deleting or renaming sheets, column widths, and cells in those rows and columns (the count is shown); slide text boxes (shown as
  unsent text to copy). After a compaction, people who still have an old version of the app open are asked to reload. Documents cannot
  be compacted yet (continue in a copy; see Documents below).
- When two people change the same thing at the same moment, only one change may remain (details per kind below).
- When several people replace the same text at once and each presses undo, the old text can appear once per person, or text someone else
  restored may not disappear (documents and slides).
- Every kind lets you open an earlier version read only (a page version runs only inside the content Worker's frame). Changes are not highlighted yet.
- After restoring a version, "Undo" goes back to the version that holds the content just before the restore, for every kind (`beforeRestore` in the restore answer; an agent can pass that number to `restore_version`).
- A room keeps changes it cannot apply yet (changes waiting for an earlier change) up to 256 KiB per person and 1 MiB per room.
  A change beyond that is refused (the app reloads its local copy). Waiting changes are not stored in versions. One message may bring
  at most 256 new writer IDs, and one person may have at most 64 IDs waiting.
- A person may send at most 300 writes per 10 seconds to one room (tabs of the same person count together). The current app for
  documents, boards and slides sends what you type every 0.5 seconds, so 60 there; sheets get 300. Writes over the limit are not saved:
  the app keeps them, waits the time the room says, and sends them again in one go (an older app reconnects and sends them again; it
  reconnects at short intervals until the window frees up, so it may hit the connection ticket limit of 60 per minute per person
  for a while, and recovers after a short wait).
  Normal editing does not reach the limit. Agent writes are not counted.
- The local `bun run dev` is for development and tests. Sign-in needs Cloudflare Access, so there is no way to sign in as a person locally.

## Documents

- Up to 50 tabs (names up to 100 characters; the last one cannot be deleted). Reorder with the menu and keyboard only. A deleted tab cannot
  be restored on its own (restoring an earlier version also restores the other tabs to that version).
- Up to 300 images per document (images in rows and table cells count too), 10 MiB each when uploaded in the app. SVG is not accepted.
- An image caption is one line of plain text, up to 500 characters (no bold or links). An image row has 2 to 6 columns and up to 24
  images (images are not cropped; on narrow screens the row uses fewer columns so no image is narrower than 96px). Images in table cells
  are shown at most 240px wide and tall.
- Callouts (note, tip, important, warning, caution; `> [!NOTE]` and so on in Markdown) cannot have their own title, colour or another
  kind, and cannot go in a table cell. A callout inside a list or another callout shows as a plain quote when the exported Markdown is
  viewed on GitHub (GitHub does not draw nested callouts).
- "Undo" after restoring a version goes back to the content just before the restore (other people's edits made in between disappear from
  the current content; they remain in the version list).
- Markdown that is not supported (footnotes, `<details>`, `> [!…]` other than the five callouts, front matter, `$$` math, tables of contents, HTML comments, …)
  becomes text or a quote, or is dropped. Images from external URLs become links.
- Export to Markdown, Word and PDF (PDF through the print dialog). Exported images: 10 MiB each, 200 MiB in total, no SVG. Exporting while
  viewing an old version exports the current content. Public link pages cannot export.
- Import (Markdown, Word) limits: 5 MB file, 50 MB unpacked, 2,000 parts, 200,000 characters of text, and 100 images per import at 10 MiB
  each (PNG, JPEG, GIF, WebP, AVIF). Over a limit, nothing is created. External images are not fetched (they become links). Several tabs
  become one, and mentions become plain text.
- Diagrams (Mermaid) render only when the operator set up the content Worker (section 2d of [`self-host.md`](self-host.md)). Diagrams
  time out after 10 seconds, and links inside them cannot be clicked. Charts: up to 100 rows and 8 series.
- Page width is 720px, 960px or full. Changes reach other people only when they reopen. Restoring a version does not restore the width.
- Comment cards beside the text are not shown to viewers or on public links.
- A document of about 1.5 million characters makes the browser slow.
- Documents cannot be compacted. Toggling formatting, fixing one character in the middle, two people typing in the same paragraph and moving
  paragraphs each add 1–2 internal structures (normal typing and deleting adds almost none). Past 80% of the limit, people who can edit
  are told the document is almost full (viewers and commenters are not). When it is full, writes are refused and the refused text stays in
  the "Text that could not be saved" box (it can be copied). To continue, press "Duplicate and continue": the copy starts from the current
  content only and does not carry the structures over. **Not copied**: comments, version history, sharing settings (the copy is private to
  you) and agent questions. Copied: the current content, images, title and page width. The agent tool (`doc_edit`) also points to a copy
  in the `fix` of its refusal when the document is full (the document read tool has no `capacity` field like boards do).

## Boards

- Up to 5,000 elements (64 KiB each, 5,000 points per line, 10,000 characters of text).
- No images, video, web embeds, stickers, export or import yet. One font only.
- When two people change the same element at once, one change remains. If "move" and "delete" happen at once, which one wins is not defined.
- Text or colour changes others make while you drag usually both remain, but can be lost when they coincide with releasing the mouse, and in similar cases.
- Sticky note colours cannot be picked from the toolbar (use the left panel). The selection colour, grid and dark-mode colours cannot be
  changed. Some menu items are still in English only.
- On narrow screens (390px), the right end of the bottom toolbar is cut off.
- Boards on public links are read-only and do not update while open. Viewers and public links do not see comment pins.

## Sheets

- Per workbook: 50,000 cells, 10,000 rows, 200 columns, 20 sheets. A cell holds up to 8,000 characters; one formula may refer to up to 2,000 cells.
- Some functions are not available (17, including `INDIRECT` and `OFFSET`). 3D references, references to other workbooks, structured
  (table) references and R1C1 notation are not supported.
- The only currency is yen (¥). Inputs like `$1,000` or `11/26/2026` become text. `00123` becomes 123.
- Whole-column and whole-row references (`A:A`) use the sheet's current size.
- After 5 seconds a calculation shows "Calculating" with a stop button; it stops at 30 seconds. Up to 200 "cannot calculate" markers. Markers are added only by the screen of someone who can edit and by sheet_read of an agent key that can write (viewers, read-only keys, `GET /api/sheets/:id` and the CSV export leave such a formula out of their own answer and add no marker).
- Formatting is bold, italic, text and fill colour (7 named colours; no custom colours) and horizontal alignment only (no underline,
  strikethrough, vertical alignment, borders, wrapping or row height). Column widths 32–800px. Styled cells count up to 50,000 per workbook.
- If two people change the style of the same cell at the same time, one of the two styles is kept whole (values and number formats are
  kept separately).
- Sheet tabs can be added, renamed, reordered and deleted. The last sheet, row or column cannot be deleted. A deleted sheet comes back
  with Undo right away, or later from the version history (formulas in other sheets that point at it show `#REF!` meanwhile).
- Copy and paste, and formatting many cells at once, up to 20,000 cells. Text starting with `=` pasted from outside does not become a formula.
- CSV import adds a new sheet (from the top bar's "…"; editors only). UTF-8 only (with or without BOM); **Shift_JIS and UTF-16 cannot be
  read** (save as "CSV UTF-8" in your spreadsheet app). Up to 4 MB, 10,000 rows, 200 columns, 8,000 characters per cell, and the cells left
  in the workbook. `.tsv` is tab-separated. Values starting with `=` come in as **text** (formulas only if you choose "import as formulas";
  even then, the whole import is refused if a formula uses a refused function or another workbook).
- CSV export writes the shown values of the used range of the open sheet (viewers and up; not on public links). Text starting with `=`,
  `+`, `-`, `@`, `|`, `%` (and full-width ＝＋－＠), a tab or a line break (also after leading spaces) gets a leading `'` so spreadsheet apps
  do not run it (numbers such as `-5` do not). Styles, column widths and formulas are not included. The HTTP route
  `GET /api/sheets/:id/export.csv` takes used ranges up to 100,000 cells, 10 times a minute per person (without the calculation Worker, formulas are written as text).
- Undo covers only your own changes (cells, styles, rows and columns, column widths, sheets). Changes someone made afterwards are not undone.
- Without the calc Worker, agents cannot read computed results, and formula checks are basic only.

## Slides

- Up to 200 slides per deck.
- A field of a layout slide holds up to 5,000 characters (characters in fields hidden by the layout count too).
- The title and subtitle of a layout slide are one line without formatting. Body text is paragraphs, lists two levels deep, bold, italic, code and links only
  (headings, quotes and the like become text).
- There are HTML slides (each written in HTML and CSS) and layout slides (text in the fields of six layouts). The lines
  below about image fields and layouts are about layout slides.
- HTML slides are drawn on a 1280×720 canvas, and what goes past the edge is cut. Up to 256 KiB of source per slide, 64 KiB of shared CSS,
  4 MiB of HTML and CSS per deck, and 12 images per slide. No scripts, external files or animation.
- Speaker notes up to 5,000 characters per slide, chapter names up to 80. Everyone who can open the deck sees the notes (public links do
  not show them).
- In the body of a layout slide, a table has up to 8 rows and 5 columns, and a field holds one chart.
- Only layout slides can be exported to PDF (through the browser's print; notes are not included). PDF export of HTML slides and
  PowerPoint export are not available yet.
- Comments are on the whole deck only (not on one slide). There are no transitions.
- An image field holds one image. SVG is not accepted.
- Changing the layout hides fields rather than deleting them. Hidden fields' content still reaches viewers' browsers (not shown on screen).
- If two people change the same slide's layout at once, one wins. If "move" and "delete" happen at once, delete wins.
- Only the person who deleted a slide can undo it, from their own screen (not after reloading).

## Pages (HTML, React, SVG, Mermaid)

- Pages need the content Worker (section 2d of [`self-host.md`](self-host.md)).
- Source up to 1 MiB. React pages can only import the provided `react` and `react-dom`.
- Pages cannot use the network, external scripts, cookies or localStorage. Links are http and https only, and are confirmed before opening.
- A page that does not respond for 10 seconds, or tries to navigate away, is stopped. The frame height does not follow the content.
- After a page is stopped, reloading the screen lets Chrome draw the next page. **In Firefox, the next page may still not draw after a reload or in a new tab** (seen locally with the app and the content on different sites; not yet checked on a real separate registrable domain). If it does not draw, quit and reopen the browser. In Firefox, the on-screen notice says so too.
- Mermaid's ELK layout is not available (the default layout is used).
- Comments apply to the whole page only.
- Admins can turn pages off for the organisation (existing pages still open).

## Projects and folders

- Up to 1,000 folders per organization, 8 levels deep. Names up to 100 characters, project descriptions up to 500.
- Up to 200 shared projects per organization, 200 members per project, and 6 pinned files per project.
- Only a person in the app can change a shared project or the folders inside it (API keys and MCP cannot).
- Not available where `PROJECTS_MODE` is `off` (section 7e of [`self-host.md`](self-host.md)).

## Sharing and public links

- Only the owner, signed in to the app, can copy a public link's URL later.
- Without `LINK_TOKEN_KEY`, public links cannot be created.
- Public links show only content saved as a version ("latest" or "pinned to a version"). **A public link to a sheet sends its values and
  formulas, and a public link to a page sends its source, to whoever opens it.**
- Image URLs on public pages expire in 10 minutes (the page fetches new ones).
- Narrowing the allowed domains does not stop existing shares.

## Comments and mentions

- Mentions cannot be placed in slide fields. Mention suggestions stop at 500 people. Comment dates have days only (no time).
- Agents cannot mention people they cannot see (shown as `(hidden)`).

## Agents (MCP)

- Images can be uploaded to documents and slides only, up to 5 MiB each, no SVG. One MCP request is up to 8 MiB.
- One board write: up to 200 units, 1,000 items, and 2,000 characters per text.
- Sheets: one read up to 10,000 cells; one write up to 100 operations, 10,000 cells and 500,000 characters. Formulas ending in an operator
  (`=1+`) cannot be written.
- One slides write: 1–100 operations, up to 200,000 characters in total. Reads are cut at 200,000 characters. Hidden fields cannot be read or written.
- One page write: up to 100 operations and 2,000,000 characters. A replace only succeeds when the search text occurs exactly once.
- Writes to publicly shared files need the owner's approval ([`agents.md`](agents.md)).
- Agents cannot restore board versions, nor versions of public sheets, pages or slides.
- Agents cannot delete or reorder tabs, change page width, send invitations, or copy a public link later.
- With the reply-only scope (`comments:reply`), an agent can only reply to and resolve threads sent to it.
- A connected agent's access lasts while it is used (no upper limit) and **ends after 30 days without use** (one hour without a refresh
  token). Access tokens last one hour. A stopped account cannot refresh. Records of used refresh tokens are removed 30 days after use.

## E-mail and invitations

- No e-mail by default. Sending needs Workers Paid and a sending domain on Cloudflare (section 7a of [`self-host.md`](self-host.md)).
- Cloudflare does not publish the daily sending limit. When it is reached, mail is sent the next day (after 00:05 UTC).
- Sending limits (24 hours): invitations 20 per person and 200 per organisation, 3 invitations received per address, 50 notifications per person.
- Deployment caps (optional setting `MAIL_CAPS`, JSON; none by default): invitation e-mails for the whole deployment (`invitesPerDay`),
  and document invitations by people who registered in the last `newAccountDays` days (`newAccountInvitesPerDay`; organisation invitations
  stay at 20). Over a cap no e-mail is sent, and the invitation link is still made. An unreadable setting makes the mail settings unusable
  (`/api/health` answers 503 and `MAIL_CAPS`).
- Notifications are batched every 10 minutes, so they can be up to about 11 minutes late. Notifications older than 24 hours are not sent.
- Invitations expire in 14 days. Nobody can be invited to an organisation as owner (admin at most). Only the person signed in with the
  invited e-mail can accept.
- Invitations nobody accepted (expired or cancelled) are deleted, with their e-mail address, 30 days after they expire (daily mail
  clean-up). Accepted ones stay.
- E-mails never contain document content or comments.

## Organization rules and audit

- Only admins signed in to the app can change the rules or read the audit log (API keys and MCP cannot read it).
- The audit log CSV holds the newest 10,000 rows.
- "Allowed invite domains" match exactly and do not include subdomains. Upper and lower case in non-ASCII domains are not treated as the same.
- Organization limits (`LIMIT_*`, [self-host.md 7d](self-host.md)) are off unless you set them. They stop only creating, uploading, publishing and inviting. After the member limit is reached, people who sign in for the first time join as guests.

## Deploying, upgrading and backups

- The "Deploy to Cloudflare" button does not work; deploy with `bun run setup`.
- The script does not create the Access applications (you create them by hand). Adding invited people to the Access allow list is also manual.
- A custom domain's zone must be in the same Cloudflare account. The content Worker cannot sit behind Access.
- Rolling back to a previous version rolls back code only; the D1 schema stays.
- Room content (Durable Objects) cannot be restored to a point in time (it starts from the last version). R2 has no restore feature from
  Cloudflare (take your own copies). See [`backup.md`](backup.md).
- When self-hosted, MCP is the only way in for agents. The HTTP API (`/api/*`) works only with an Access service token
  (section 3a of [`self-host.md`](self-host.md)).
