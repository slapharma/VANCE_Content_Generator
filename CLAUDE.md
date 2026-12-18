# VANCE Content Generator — Claude Context

## Related projects (added 2026-05-15)

- **Beta / agency platform**: `C:\Users\clift\.claudeprojects\SCF-Multi-Agency` (a.k.a. CliftonAi-Content). Beta is a clone-and-extend of this project that adds the multi-tenant agency layer + serves as public showcase. Changes here (alpha) flow downstream to Beta via the ship pipeline — see `SCF-Multi-Agency/docs/topology.md`. **Don't touch SCF-Multi-Agency from this folder** — Beta lives on the `cliftonflack` GitHub account, this project may be on a different one.
- **Stale brand iterations**: `merlows.vercel.app` (merlowscontent), `ibdhealthhub.vercel.app` (ibdhealthcontent) — to be re-onboarded onto Beta in Phase 7 of `SCF-Multi-Agency/docs/plan.md`.

## Propagating learnings to Beta

Any project-specific learning, fix, gotcha, or architectural note discovered while working here that should also reach Beta (and downstream brand iterations) → **append to `docs/learnings-from-alpha.md`** using the format defined at the top of that file. The ship pipeline merges that file forward automatically alongside code. Universal learnings (Windows quirks, tool gotchas not specific to this project) still go to `~/.claude/lessons.md`. When in doubt, prefer `docs/learnings-from-alpha.md` — false positives are cheap, false negatives are expensive.

## Architecture
- **Single-file app**: entire UI lives in `index.html` (inline JS/CSS). No build step.
- **No local dev server**: verify by deploying — `vercel --prod --yes`. Never run preview_start for this project.
- **ES Modules**: `"type": "module"` in package.json; all imports must use `.js` extension.
- **KV persistence**: `@vercel/kv` for all data. Env vars: `KV_REST_API_URL`, `KV_REST_API_TOKEN`.

## Branding
- This project is **Vance Medical Foods** (vancemedicalfoods.com)
- Production URL: `https://vance-content.vercel.app` (Vercel project: `vance-content-generator`)
- All prompts, emails, headers, and UI must reference "Vance Medical Foods" / "vancemedicalfoods.com".

## Deployment
- **Raise the version number on every production deploy.** No exceptions, including a one-line fix.
  - The version is stored only in `package.json` (`"version"`). `GET /api/version` (`api/version.js`) reads it, and the app header shows it. Do not add a second copy.
  - Before each `npx vercel --prod`, run `npm version <level> --no-git-tag-version` in the repo root. It changes `package.json` and `package-lock.json` together. Do not run `npm version` without `--no-git-tag-version`, because it makes its own commit and a git tag.
  - Level: `patch` for a fix, a copy change or a style change. `minor` for a new feature or a change that a user can see. `major` for a structural change (data shape, routing, sign-in). If you are not sure, use `patch`.
  - Commit the new number on the same branch as the change, before the deploy. The deployed number must then match `origin/main` after the merge.
  - One deploy gets one new number. A second deploy of the same commit (for example after a failed deploy) keeps the number.
  - After the deploy, open `GET /api/version` on the new deployment URL, not on the production alias, and check the new number. The alias can show a cached answer for up to 5 minutes (`max-age=300`).
  - Say the old and the new number in the deploy report.
- GitHub auto-deploy is **disabled** (`"github": {"enabled": false}` in vercel.json).
- Deploy: run from the repo directory (re-link Vercel project to `vance-content-generator` first if needed). The Vercel CLI is **not globally installed** on this machine — use **`npx vercel --prod --yes`** (a bare `vercel …` errors with "not recognized"). First-time auth: `npx vercel login` (interactive, once; auth then caches under `%APPDATA%\com.vercel.cli`).
- **Terminal hand-offs**: when giving the user any command to run manually (deploy, scripts, etc.), ALWAYS prefix it with `cd "H:\My Drive\.CLAUDE-Projects\Claude-VANCE\VANCE-ContentGenerator"` first (quoted, the path has a space) — deploys and the `scripts/*` tools must run from the repo root, and the user is often in another directory.
- **Vercel Pro** (upgraded 2026-05-14): unlimited functions, `maxDuration: 300` on both catch-alls, up to 40 cron jobs. Hobby workarounds lifted — see `.claude/vercel-pro-audit-20260514.md` for full list.

## Vercel Routing (Critical)
- All automation routes handled by `api/automation/[...slug].js` (single catch-all).
- In non-Next.js Vercel: slug key is `req.query['...slug']` (three literal dots), NOT `req.query.slug`.
- Multi-segment paths arrive as a **slash-joined string** (e.g. `'rules/abc'`), not an array — always `split('/')`.
- **Never create** subdirectory handler files (`api/automation/rules/index.js` etc.) — they intercept the catch-all even if listed in `.vercelignore`.
- Handler logic lives in `lib/automation/handlers/` (doesn't count toward function limit).

## Automation sign-in
- Every `/api/automation/*` request passes `authorize()` (`lib/automation/guard.js`) in the catch-all before any handler runs. The policy comes from `policyFor()` in `lib/automation/routes.js`.
- Policies:
  - `public`: no check. `approve` GET and POST, and `logs` GET.
  - `webhook`: no check in the catch-all. `telegram` POST checks the `x-telegram-bot-api-secret-token` header in its own handler.
  - `cron`: `Authorization: Bearer <CRON_SECRET>`, compared in constant time. `x-vercel-cron` is never accepted. If `CRON_SECRET` is unset or empty, every cron request is denied. `run` GET uses this policy.
  - `session`: a signed-in user with role `admin` or `content`. `run` POST uses this policy.
  - `admin`: a signed-in user with role `admin`. Used for `auth/config` and the `auth/*` OAuth routes.
- The route table is `routeTable` in `lib/automation/routes.js`. A route that is not in the table gets 401 `Not authenticated`. This covers an unknown first segment, an unknown sub-path, and a method the table does not list.
- `lib/automation/route-table.test.js` scans the `first === '...'` dispatch lines in the catch-all. It fails when a dispatched segment has no table entry.
- `logs` GET stays `public` on purpose. Two uptime monitors read it and send no credential. The header of `lib/automation/handlers/logs.js` gives the reason. `logs` POST needs any signed-in user. `logs` DELETE needs `admin`. Both checks run inside `logs.js`.
- Approval (`approve`):
  - Email links carry a signed JWT in `?token=`. GET and POST with a token verify it with `JWT_SECRET`. A bad or expired token gets a 400 page.
  - A POST with no token needs a session when `channel` is not `timeout`. A POST with `channel: 'timeout'` needs the cron Bearer. The timeout sweep (`processTimeouts` in `lib/automation/handlers/run.js`) sends that header and skips the call when `CRON_SECRET` is unset.
  - `approve` returns 500 `Approval unavailable` when `JWT_SECRET` is unset.
- Telegram: the webhook returns 401 when `TELEGRAM_WEBHOOK_SECRET` is unset or empty, and when the header does not match.
- Sessions (`lib/auth.js`): the session secret is `JWT_SECRET`. When `NODE_ENV` is `production` and `JWT_SECRET` is unset, the code has no secret. Sessions cannot be signed or verified. Outside production, the code falls back to the string `dev-secret-replace-in-production`.
- Rule for new code: every new automation route gets a policy in `lib/automation/routes.js`. Add the route to the table in the same change as the dispatch line. Do not check sign-in only inside a handler. `logs` is the one exception, for the reason above.

Known gaps, not fixed:
- `lib/automation/notify.js` and `api/review/send.js` sign tokens with `process.env.JWT_SECRET ?? 'dev-secret-replace-in-production'`. They do not check `NODE_ENV`, so the known string applies in production too. `approve` rejects every token while `JWT_SECRET` is unset, so these tokens fail there. The fallback should still go.
- The OAuth callbacks in `lib/automation/handlers/auth.js` (`google/callback`, `dropbox/callback`) do not check a `state` value. The sign-in callback in `api/auth/google/callback.js` does check `state`.
- The social cron reads the `x-vercel-cron` header (`lib/social/handlers/cron.js` line 23, `lib/social/handlers/connections.js` line 239). That header is not a secret.

## UI Patterns

**The UI mirrors the Customer Service console** (`cs.vancemedicalfoods.co.uk`, source
at `Ai-projects-VANCE/CustomerService/app/public/`). Three stylesheets, in this order:

1. `vance-ui.css` — shared estate tokens + mobile shell. **Vendored, byte-identical
   across V-Net, CS, the Alerts dashboard and here.** Never fork it locally; change it
   upstream, bump the version header, copy it to every repo.
2. the inline `<style>` in `index.html` — this app's own feature CSS only (generator,
   pipeline board, calendar, social console, category editor, wizards).
3. `vance-cs.css` — the CS design layer: tokens, shell, sidebar cards, primitives, plus
   a bridge section mapping this app's legacy class names onto them.

Loading (3) last is deliberate — it lets a legacy class be restyled without hunting
down its original rule. Anything added to the inline block will be *overridden* by
`vance-cs.css`, so put new shared styling there instead.

- Shell: `.app` (grid) → `.header` + `.main` → `.sidebar.v-drawer#sidebar` + `.content#content`.
  `html`/`body` are `overflow:hidden`; **`#content` is the only scrolling region** — reset
  `#content.scrollTop`, never `window.scrollTo`.
- Sidebar is a stack of cards, not a list: `.review-hub` (Operations) then `.nav-panel`s.
  Flat rows are `.rh-row`, expandable groups are `.np-group` > `.np-btn` + `.np-menu` > `.np-item`.
  Adding a destination means a row **and** an entry in `allTabs`.
- `switchTab('tab-name')` — tab views are `<div id="view-tab-name">`; nav buttons are `#tab-<name>`.
- All tabs registered in `allTabs` array inside `switchTab()` — add new tabs there.
- Wizard: 5-step rule wizard uses shared element IDs (`wizName`, `wizPanel1`–`5` etc.) — only one instance in DOM at a time.
- `openRuleWizard(editId?)` navigates to `view-automation-new`; `closeRuleWizard()` returns to `automation-rules`.
- Wizard validation is inline: `wizShowError(msg)` / `bibShowError(msg)` write to a
  `.callout.critical` region. **Do not reintroduce `alert()`** — it hides the field it
  is complaining about.
- `--radius: 10px` / `--radius-sm: 7px`, from `vance-cs.css`. *(Reversed 2026-08-06.
  This file previously said "0px, all corners square by design"; square edges were
  unique to this one app in the estate and did not survive the CS mirror.)*
- Do not add page padding or a `max-width` to a view container — `.content` owns the
  gutter and `.content-inner` owns the measure. `vance-cs.css` §5 neutralises the ones
  that predate this.
- Category SVG icons: `getCatSvgIcon(catId)` — used on both dashboard and categories page. Add new categories here.

### Looking at the UI without deploying
`python scripts/build-render-harness.py` writes a gitignored `_harness.html` that renders
the shell and all 18 views from the working copy. Visual checks only — there is no API
behind it, so every view renders empty.

## API Patterns
- All handlers export a named function + default Vercel handler.
- Reviewer data shape: `{ id, name, email, role }` — role is `'must_approve'` | `'reference'`.
- `api/reviewers/index.js` supports GET, POST, PATCH (role update), DELETE.
- **Auth endpoints** live under `/api/auth/*` (login, logout, me, change-password) — split out from reviewers in the Pro upgrade.
- **Content sub-routes**: `/api/content/master-prompt`, `/api/content/ab-config`, `/api/content/usage-record`, `/api/content/usage-summary`, `/api/content/archive`, `/api/content/[id]/ai-revise`, `/api/content/[id]/apply-revision`.
- Two admin-only diagnostic endpoints stay piggy-backed on `/api/content?action=`: `email-diagnostic` and `backfill-review-sync` (no client callers, invoked via curl).
- Shared user CRUD helpers (`loadUsers`, `saveUsers`, `buildUser`, `safe`, `validUser`) live in `lib/users.js`. Revision-LLM helpers (`callRevisionLLM`, `buildRevisionPrompt`) live in `lib/revise.js`.

## Fact-check gate
- The gate lives in `lib/factcheck/`. It checks an article's citations, numbers, claims and title, and its hero image. The result is saved on the content item as `item.factCheck`.
- Only the server writes `factCheck`. `PUT /api/content/:id` deletes any `factCheck` the client sends. `GET` returns the full report to a signed-in caller and the `slimFactCheck` form to anyone else, because the full report holds source quotes.
- `verdict` is `pass` or `blocked` (`runFactCheck` in `gate.js`). `enforce.js` also accepts `corrected`, but only `correct.js` writes it. The one live caller is `api/content/[id]/fact-check-correct.js` (see "Fix loop" below).
- The check level comes from the whole item. `profileForItem` in `lib/factcheck/profiles.js` takes the strictest of three levels: the level of `item.category` (`profileFor`, map `CATEGORY_PROFILES`), the level of the section named by `item.wpCategorySlug`, and the level of the section named by `item.subCategory`. The report stores the level as `profile`.
- Why the item and not only the category: `api/publish/index.js` picks the WordPress section from `item.wpCategorySlug` first, then from the category, and it adds `item.subCategory` as a second term. An editor can set all three fields. A level taken from the category alone would let a light category publish under the clinical-reviews section with no check.
- `CATEGORY_WP_SLUGS` (`profiles.js`) maps each category to its WordPress slug. It must equal `CATEGORY_SLUG_MAP` in `api/publish/index.js`. `profiles-item.test.js` checks this.
- A `wpCategorySlug` that is not a known section slug gives `strict`. A text `subCategory` that names a known section (by id, slug, or slug without its `content-` or `gastro-` prefix) takes that section's level. Free text changes nothing.
- Check levels:
  - `strict`: `clinical-reviews`, `white-papers`. Every area must be checked. Every fail blocks.
  - `standard`: `industry-news`, `op-eds`. No source is needed. With a source, a conflict with the source blocks. Other problems become notes.
  - `light`: `ibd-living`, `infographics`. Same as `standard`. A hero problem does not block. With no source, the references in the article are also looked up in PubMed (see "Light, no source: reference check").
- Fail closed. A category that is not in `CATEGORY_PROFILES` gives `strict`. A missing category gives `strict`. So does `uncategorised`, the default for an item with no category.
- Rule for new code: add a new category id to `CATEGORY_PROFILES` and to `CATEGORY_WP_SLUGS`. Until you do, the category is `strict`.
- A run that could not be confirmed never passes. `runFactCheck` takes the no-source route for `standard` and `light` only when no `skipVerifierReason` is set. The fact-check endpoint skips the run when the source packet read throws, and saves a blocked report.
- Rules by level (`softenChecks` in `profiles.js`). A fail blocks. A note does not block.
  - No source: `strict` blocks with `no_source` when the packet kind is `none`. `standard` and `light` set the four text areas to `not_applicable`. `light` also checks the citation area (see "Light, no source: reference check").
  - Contradicted claim (`claims`, defect 2): fail in all three levels.
  - Unsupported claim (`claims`, defect 3): `strict` fail. `standard` and `light` note.
  - Study-design wording (`claims`, defect 5): `strict` fail. `standard` and `light` note.
  - Number mismatch (`numbers`, defects 4 and 6): `strict` fail. `standard` and `light` note.
  - Wrong citation (`citation`, defect 1): fail in all three levels. Citation checks run only when the source is a PubMed record. With no source, `light` runs the reference check instead (see below).
  - Wrong paper title (`title`, `wrong_paper`, defect 1): fail in all three levels.
  - Overstated title (`title`, `overstated`, defect 2): `strict` fail. `standard` and `light` note.
  - Hero not checked (`hero`, `not_checked`): `strict` and `standard` block. `light` ignores it.
  - Hero violated (`hero` rules, defects 8, 9 and 10): `strict` and `standard` fail. `light` note.
- Number reading (`numbers.js`): a source number can be written in words. "Four hundred" gives 400 and "two hundred and fifty" gives 250. A bare "hundred" or "thousand" gives a value only after a number word or "a"/"an", so "several hundred" gives no value. A run of number words gives its total only: "nine hundred ninety-nine" gives 999 and not also 99, and "twenty-five" or "twenty five" (a tens word, then a unit word, with a hyphen or spaces between) gives 25 and not also 20 and 5. A comma, a full stop, "and" or a line break ends the run. Trial registry ids (CTRI, NCT, ISRCTN, EudraCT and others) in the article are not read as numbers. Defect 4 (`numbers.empty_body`, a clinical review with no number) applies only when the source has a result number. Citation-record lines (`Volume:`, `Pages:`, `PMID:`) and journal locators do not count. The article side also reads number words, under the rule in the next bullet.
- Number words on the article side (`scanNumberWords` in `numbers.js`, used by `articleTokens`): the article reads a word figure only where the same figure in digits would be a count. A count noun, a unit or "percent" must follow after one to three spaces, tabs or no-break spaces. So "one hundred patients" is checked, and "ninety-nine percent" is checked as a percentage. A failure is `numbers.num` or `numbers.pct`, defect 6, with the detail "<phrase> is not in the source." A word figure also counts as a body number for defect 4 (`numbers.empty_body`). The reason for the rule: prose such as "One of the patients" or "a ten-minute visit" would give false fails that the fixer cannot clear.
  - Not read, so these fail open: a word with no noun, unit or percent after it ("One of the patients", "The second group", "Twelve responded"); a hyphen straight after the word ("ten-minute", "twelve-week", "one-third", "two-thirds"); fractions and ratios in words ("one third", "three quarters", "seven of twelve"); an article-led "a hundred" or "a thousand", which also misses a real "a hundred patients"; "several hundred"; a gap of four or more spaces; a word figure on another line from its noun; a count noun that is not in `UNIT_AFTER`, or an adjective between the word and the noun ("twelve trials", "ninety-nine mice"). Four more cases are skipped on purpose (`skipWordFigure`): a word figure right after a dash ("twenty–five" with an en dash), a word figure right after "point" ("two point five percent"), the pronoun "one" ("no one patient"), and a sentence that opens "One day". A "%" sign right after the word figure counts as percent.
  - Source side: every number word is a source number. A word figure before "percent" or "per cent" is also a stated percentage (`pcts` in `indexSource`), unless it is only the tail of a longer figure (`skipSourcePct`): "two point five percent" and "twenty" + a typographic dash + "five percent" do not state 5%. The source rule is narrower than `skipWordFigure` on purpose. A skip on the article side fails open, but a skip on the source side fails closed (a correct article "5%" would fail "not as a percentage"). So "At this point five percent", "at one point five percent", "that one percent" and the range "two–five percent" still state their percentage. A lone "one" after "at" is the idiom "at one point", not a decimal lead; "one point five percent" with no "at" is still read as 1.5. Both sides change together. Otherwise correct text fails with "not as a percentage".
  - Still digits only: `scanNumbers`, `sentenceNumberKeys` (used by `claims.js` and `quotes.js`), `sourceHasResultNumbers` (defect 4 on the source side) and `unbackedNumber` in `correct.js`. A sentence with only a word figure is not sent to the claims check by its number, and it does not tie a quote to its sentence. `unbackedNumberWord` in `correct.js` already requires a rewrite that keeps the number words from its quote.
  - Effect on live articles: an article in AP style ("after two weeks", "one patient", "three capsules") now gets `numbers.num` failures when the source writes the figure differently ("14 days"). This matches the digit rule. It blocks in `strict` and is a note in `standard` and `light`. An article that passed before can now fail, so watch the first live runs. The fixer control `unbackedNumberWord` checks that the same word is in the quote, not its value, so a rewrite "one hundred patients" against the quote "one hundred and twenty patients" passes the control and the re-check then blocks it.
  - Tests: `lib/factcheck/numbers.test.js`, section "article side: numbers written as words".
- `enforce.js` refuses a hero that was checked and failed, with `hero_failed`, in `strict` and `standard`. `light` accepts it.
- The fixer (`correct.js`, route `POST /api/content/:id/fact-check-correct`) changes text only. It ignores hero checks and carries the old hero result into the corrected report (`carryHero`), so a failed hero keeps the report `blocked` and `enforce.js` still refuses it. The screen hides "Propose fixes" for a hero problem only when the hero is the only area that needs action (`factCheckFixBlocker`). After an apply, `factCheckFixDoneText` claims a pass only for a `pass` report.
- When the fixer stops because the re-check still fails, `correctArticle` returns `open`: the failed non-hero checks of that re-check as `{ id, area, defect }`, labels only, at most 30. It is `[]` when no re-check failed in the last round that ran, and on a pass or corrected result. The route saves it on the `fix_blocked` history entry and sends it in the blocked response. `factCheckOpenText` turns it into "Still needing action: Numbers (2), Claims (1)." for the history line and the error text.
- Loop state `text_fixed_image_open` (`loopStatus` in `history.js`, mirrored by `factCheckLoopStatus` in `index.html`): the last check failed only on the hero, and an earlier check on a different text had a failure outside the hero. `ui-helpers.test.js` runs both functions on the same histories.
- Wording rule for the Fact check panel: a reader sees `Needs action`, `For information` and `Passed` (`FC_RESULT_LABELS`), never the raw words `fail` or `defect`. The rule number is a `title` tooltip. The panel uses amber and grey, not red. The red `.fcp-removal` and `.fcp-error` styles stay, because they mark a sentence that is removed and an error. Reason texts in `FACT_CHECK_REASON_TEXT` say "need action" and "did not meet the rules".
- Fact check panel (`renderFactCheckPanel` and `fcSplitChecks` in `index.html`): `Needs action` stays in view. Every check whose result is not `pass` or `note` counts as action, including an unknown result. `For information` (notes) and `Checks passed` (passes) are closed lists.
- `REPORT_VERSION` is `2`. A report with any other `version` is refused with `report_version`.
- `reportMatchesItem` (`enforce.js`) refuses with `profile_missing` when the report has no `profile` string.
- `reportMatchesItem` refuses with `profile_changed` when the report `profile` differs from `profileForItem(item)`. A change of category, `wpCategorySlug` or `subCategory` after the check therefore refuses the report. `evaluateFactCheck` returns that refusal.
- `slimFactCheck` in `lib/factcheck/slim.js` also sends `profile`.
- The Fact check panel shows `Check level: <profile>` in its header line, from `factCheckProfileText` in `index.html`. A report with no valid `profile` shows no line.
- The screen's stale hint (`factCheckStaleReason` in `index.html`) does not compare `profile`. The server makes that check.
- The mode is the KV key `vance:factcheck-mode` (`FACTCHECK_MODE_KEY` in `mode.js`):
  - `off`: the gate does not run. `POST /fact-check` answers 409 `fact_check_off`.
  - `shadow`: the gate runs and saves a report. `assertFactChecked` logs `[factcheck] would_block` and never refuses.
  - `enforce`: `assertFactChecked` refuses a move that has no current passing report.
  - Key unset: `shadow`. Key set to any other value: `enforce`.
- Two readers exist on purpose. `readEnforceMode` (used by `enforce.js` and the endpoint) returns `enforce` when the KV read throws, so a store outage cannot open the gate. `getFactCheckMode` (used by `shadow.js`) returns `shadow` on a read error, which changes nothing. Do not use `getFactCheckMode` for an enforcing check.
- Rule for new code: every path that moves a content item to `in_review`, `approved`, `scheduled` or `published` calls `assertFactChecked(item, { target })` before its KV write, its email and its publish call.
- `lib/factcheck/status-writers.test.js` scans `api/` and `lib/` for status strings and `content:` writes. Each file it finds must be listed as `GATED` (it must import `enforce.js` and call `assertFactChecked(` or `chooseFactCheckRoute(`) or as `exempt` with a reason. A new writer fails the test until it is listed.
- The test cannot see a second branch in a gated file that writes without the call, because it checks only that the call text exists. It also cannot see a write whose key is built in a variable, and it skips test files. Its header comment lists the limits.
- A stored report is stale when `reportMatchesItem` (`enforce.js`) finds a change in the body (`bodyHash`), the title (`titleHash`), the excerpt (`excerptHash`), the category (`category`), the check level (`profile`), the hero image address (`heroSrcHash`) or the hero category (`hero.category`). It also refuses a report with no hero part, a report with no `profile`, and a report whose `version` is not `REPORT_VERSION`. The excerpt hash proves only that the excerpt did not change after the check: no check reads the excerpt text. A new item field that reaches WordPress needs a hash here too.
- Endpoint: `POST /api/content/:id/fact-check` (`api/content/[id]/fact-check.js`). Roles: `admin` or `content`. It runs the text gate and the hero check on the stored source packet and writes `factCheck` only. It never changes status, title, body or hero. Body `{"force": true}` runs the checks again. Without `force`, a stored report that matches the item and whose `reason` is not `not_checked` returns with `cached: true` and no model call.
- Tests: `package.json` has no test script. Run `node --test` from the repo root (`engines`: Node 24.x). `node --test` reads its arguments as globs, so escape a `[` in a path: `node --test "api/review/[[]token].edge.test.js"`. Unescaped, the pattern matches no file, zero tests run and the exit code is 0.
- State: no non-test code writes `vance:factcheck-mode`, so the mode in use is whatever the KV value holds. `correct.js` is called only by `scripts/factcheck-eval.mjs`, tests and the fix route below. `correct.test.js` pins this list.

### Light, no source: reference check
- It runs only for `light` with no source. `runFactCheck` (`gate.js`) calls `checkReferences` (`lib/factcheck/references.js`) in its no-source branch. `standard` and `strict` do not run it. `runFactCheck` takes a `fetchFn` argument that replaces `fetch`. The tests pass their own.
- `checkReferences` reads the reference lines with `referenceEntries`. It removes repeated lines. It checks the first 12 references only. The rest count as unverified.
- For each reference, it reads the PMID from the line. Without a PMID, it reads the DOI and runs one PubMed `esearch` on `[AID]`. Only one match counts as the record. Zero or several matches give no record.
- The DOI lookups stop when 40 seconds have passed. The check tests the time before each lookup. It does not test the time during the `efetch`.
- Then it runs one `efetch` for all records. `checkCitation` (`citation.js`) compares each reference with its record.
- The first author in the reference must be the first author of the record. `firstAuthorChunk` takes the line up to the first initials. A matching author later in the line does not count.
- Known gap: `citation.js` still accepts the surname of the first author anywhere in the line. That check runs for source papers. It is not fixed.
- Results:
  - A wrong DOI, PMID, first author, year, volume or journal fails as defect 1 in the `citation` area. The fail blocks in every level.
  - A reference that matches its record gives the pass `citation.references_verified`, with the count.
  - A reference that cannot be compared gives the note `citation.references_unverified`. This covers: no DOI or PMID, no author before the year, no single record, and PubMed did not answer. A reference that cannot be compared never fails.
- The citation area (`report.areas.citation`):
  - `checked`: at least one reference was compared or failed.
  - `not_checked`: no reference was compared or failed, and PubMed did not answer or the 40 second budget ran out. The article does not pass.
  - `not_applicable`: no reference was compared or failed for any other reason. This includes an article with no reference lines. The article can then pass, with its note.
- Wrapped references (`lines.js`): the lines of one reference are joined before the check. The code joins the first line and up to three more lines. A whole-line markdown link counts as a reference line. After the identifier, the words `accessed` and month names are allowed. Numbers are not checked.
- A reference line can start with a label: `Reference:`, `Source:`, `Citation:`, `Ref:`, `Author:` or `Authors:` (bold or not). The authors must follow the label at once. `isReferenceHeading` does not accept `Authors` as a reference-section heading.
- Not covered by `lines.js`: a reference after prose on one line, a `Source article:` prefix, `et al.` with no comma after the surname, and a trailing `(open access)`. A line that is not read as a reference is not compared and is not counted in the note.
- Figure test for reference lines (`hasClaimFigure` in `lines.js`): a line that opens like a reference is read as content when a claim figure stands between its first author and its year. A line that is content is checked by the numbers and claims checks. A claim figure is a bare count ("40 patients", "n = 40", "10-20"), a figure with a result suffix ("3-fold", "3x", "40mg/day"), a year-valued figure before a count noun or a unit ("Cured 2000 patients", "2000 µg/g"), or a figure in the text that the author match took into its lead ("40 in IBD."). A name is not a claim figure: "COVID-19", "IL-6", "5-ASA", "12-week", "D3", "25(OH)D", "5.5-year", a bracketed or bare year ("Study 2019"), a list marker ("1.", "[3]") and a label number ("Reference 12:"). A figure after a lead word is a name only when the lead word, the digit count and the next word agree (`NAME_WORDS`, `LABEL_WORDS`, `COUNT_NOUNS` in `lines.js`): "type 2", "phase 3 trial" and "stage 3 cancer" are names, "group 40 patients", "factor 10" and "vitamin 50 mg" are results. The rule fails closed. A real reference whose title holds a bare count ("Outcomes in 12 patients", "12 weeks", "week 52") is read as content, and its volume and pages are number-checked. Inside a reference section `isSectionReference` still reads any author-and-year line as a reference, so this test does not reach it. A claim with no figure at all ("Butyrate cured colitis.") cannot be told from a title and is still read as a reference.
- Known gaps in the figure test, not fixed: `isSectionReference` (above); a figure joined to a letter as a count ("5k patients", "40th"); `p<.001` and a figure after a comma with no space (the look-behind in `CLAIM_NUMBER` blocks "." and ","); a count noun that is not in `COUNT_NOUNS` ("group 4 outpatients"); the article-side number-word gaps (see "Number words on the article side" above); and a run of 400 "hundred" words gives Infinity in the source index.
- Tests: `lib/factcheck/references.test.js` and `lib/factcheck/gate-light-references.test.js`.

### Fix loop (found, fixed, rechecked)
- History: `item.factCheckHistory` (`lib/factcheck/history.js`), newest last, capped at 20. Entry types: `check`, `fix_proposed`, `fix_blocked`, `fix_applied`, `fix_rejected`. An entry holds ids, counts, hashes, names and times. It never holds article text or source quotes.
- Only the server writes it. `PUT /api/content/:id` deletes a client copy (as for `factCheck`). It is left out for callers who are not signed in: `GET /api/content/:id`, `GET /api/content` and `POST /api/schedule`. Do not use `auditLog` for proof: `PUT` lets a client overwrite it.
- `loopStatus` (history.js) gives `not_checked`, `problems_found`, `fix_proposed`, `fixed_and_passed` or `passed_first`. `factCheckLoopStatus` in `index.html` mirrors it, and `ui-helpers.test.js` runs both on the same cases.
- Route: `POST /api/content/:id/fact-check-correct`, body `{ action }`. Roles `admin` or `content`. `propose` runs `correctArticle` and saves a proposal (`factcheck-proposal:<id>`, 24 hours, one at a time per item). `apply` needs `confirm: true`, and `confirmRemovals: true` when a sentence is removed. It uses the proposal once, and refuses with `text_changed` or `proposal_stale` when the text, check level, excerpt or hero changed after the check. `reject` and `view` complete the set. There is no auto-apply at any check level. The route never changes the status.
- Known limits: the history write re-reads the item and saves it whole, so a save that lands in that window can be lost (same as `shadow.js`). There is no per-user rate limit on `propose`, only the per-item lock.

## Content list and archive
- List screens read `readContentList` (`lib/content-list.js`) through `GET /api/content?slim=1`. The review-tasks and summary actions use it too. Do not build a list by reading `content:<id>` one record at a time.
- Why: a full record can hold a hero image as a base64 string. In December 2026, 600 records came to 207 MB, and 98% of that was hero images. Every list request read all of it and took 9 to 12 seconds before the first byte. A list row needs about 1.5 KB per record.
- Each item has three keys, named in `lib/content-keys.js`: `content:<id>` (the full record), `content-rev:<id>` (a revision counter) and `content-light:<LIGHT_VERSION>:<id>` (the light copy for lists).
- `lib/kv.js` raises `content-rev:<id>` in the same transaction as every write or delete of `content:<id>`. A light copy counts as current only when its `rev` equals the counter. The counter is read before the full record, so a write during a read leaves the copy stale. It is then built again.
- Raise `LIGHT_VERSION` in `lib/content-keys.js` when `toListItem` (`lib/content-list.js`) changes what it returns, or when a change to the fact-check profiles changes which reports are stale. Old light copies are then ignored and built again.
- Also raise `LIGHT_VERSION` when a rollback to a version that does not raise the counter is followed by a new deploy. Without that, a light copy written during the rollback can match the counter and be served as current.
- Every writer of a content record uses `lib/kv.js`. A script that imports `@vercel/kv` directly must raise `content-rev:<id>` in the same transaction as its write, or the list can serve the old copy. Light copies expire after 3 to 7 days, so an old copy does not stay for ever.
- Archive is a flag beside `status`, not a status. It is stored as `archived` and `archivedAt` on the record.
- Only `POST /api/content/archive` sets the flag. Its body is `{ ids, archived }`, with at most 1000 ids. `PUT /api/content/:id` removes `archived` and `archivedAt` from client input.
- Only a published post can be archived. Any other status returns `skipped` for that id. An already matching flag returns `unchanged`.
- Every writer that moves a post out of `published` clears the flag: `PUT /api/content/:id`, `apply-revision.js` and `api/review/send.js`. A new writer of this kind must do the same. Archiving and restoring do not change `updatedAt`.
- Archived posts are hidden on the Pipeline board only, behind "Show archived". `pipelineBoardItems` in `index.html` does this. The other screens do not filter on `archived`. The header of `api/content/archive.js` says that archived posts stay live on WordPress and stay in the Library, the Approval Log and the social pickers.
- Trash is different. A trashed post has `status: 'trash'`. "Empty trash" (`emptyTrash()` in `index.html`, admin only) deletes each trashed post with `DELETE /api/content/:id`. Archiving deletes nothing.

## OpenRouter Models
- Free models use `:free` suffix (e.g. `google/gemma-3-27b-it:free`).
- MiniMax exception: `minimax/minimax-m1:extended` (free tier, extended context variant).
- Fallback chains: `FALLBACK_MODELS` (general) and `INFOGRAPHIC_MODELS` (structured content).

## Telegram Bot
- Token and chat ID stored as Vercel env vars: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- Webhook secret: `TELEGRAM_WEBHOOK_SECRET`. Verified via `x-telegram-bot-api-secret-token` header.
- Test endpoint: `GET /api/automation/telegram-test`.

## Stop Hook
- The `[Preview Required]` stop hook from plugins does not apply to this project — there is no local dev server. Ignore or disable it.
