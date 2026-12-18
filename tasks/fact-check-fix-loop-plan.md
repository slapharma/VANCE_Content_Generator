# Fact-check: the found, fixed, rechecked loop (Phase 7 plan)

Date: 2026-12-16. Status: plan only. Nothing in this plan has started.
Base: `main` at `e42ef29` (category check levels are live, PR 60).
Comes after: `tasks/fact-check-phase6-plan.md` steps A and B (see section 7).

## 1. Goal

A person can see, for one article, this chain:

1. **Found**: the check failed. The list of problems is kept.
2. **Fixed**: the text was changed. The edits are kept, with who made them.
3. **Rechecked**: a full check on the new text passed. The pass is tied to the exact text.

Today none of this is kept. The check only reports. A pass does not show that a problem was fixed.
A new report replaces the old one, so the list of problems is lost.

## 2. What already exists (do not rebuild)

| Part | Where | State |
|---|---|---|
| Correction loop | `lib/factcheck/correct.js` `correctArticle` | Built and tested. Not called by live code. |
| Safe write of a correction | `applyCorrection` (same file) | Built. Takes a body snapshot, logs an event, saves body, title and report. Refuses when the text changed after the check (`text_changed`). |
| Model call for the corrector | `lib/factcheck/corrector.js` | Built. Not used live. |
| Body snapshot and event log | `lib/article-history.js` `snapshotBody`, `logEvent` | Live. |
| Edits and notes in the panel | `renderFactCheckPanel` in `index.html` | Shows `fc.edits` and `fc.notes` when a report has them. |
| Stale-report check | `reportMatchesItem` in `enforce.js` | Live. A text change makes the old report invalid. |

## 3. What the corrector will NOT fix (a person must)

`correctArticle` returns `blocked` and makes no edit for:

- an article that was not checked (`not_checked`);
- a wrong paper (title defect 1);
- more than 12 failed sentences (`MAX_TARGETS`);
- an edit that would leave less than half of the checkable sentences.

The plan must also treat these as "needs a person": no source (`no_source`) and every hero failure.
The corrector edits text only. It never changes the hero image.
(Confirm each point in step 1 by reading `planCorrection`, `correct.js` line 221.)

## 4. Design

### 4.1 Keep the history (found)

- Each run of `POST /api/content/:id/fact-check` adds one event to the item event log
  (`logEvent`, type `fact-check`). The event holds: time, actor, verdict, check level (`profile`),
  the failed checks as `{ id, area, defect }` only, and the body hash.
- No source quotes and no article text go into the event. Those stay in `factCheck`.
- Cap the list of fact-check events at 20 per item. Drop the oldest first.
- **Decided in step 1 (2026-12-16): use a separate field `factCheckHistory`, not `auditLog`.**
  Reason: `PUT /api/content/:id` does `{ ...req.body }` and deletes only `factCheck`
  (`api/content/[id].js` line 69 to 71). A client can therefore overwrite `auditLog` and `versions`.
  A history that a client can forge cannot prove "found, fixed, rechecked".
  So `PUT` must also delete `factCheckHistory`, and the server alone writes it.
  `auditLog` is uncapped and append-only, so it has no cap to reuse. `factCheckHistory` is capped at 20.
- The fixer still calls `logEvent` for its body snapshot (`applyCorrection` does this already).
  That is a second record, not the proof.

### 4.2 Propose, then approve, then apply (fixed)

The model proposes. A person approves. Code applies. Nothing is written to the article before approval.

- `POST /api/content/:id/fact-check/correct` with `{ "action": "propose" }`:
  runs `correctArticle` on the stored item and source packet. It saves the result as a proposal
  under a separate KV key with an expiry (24 hours). It does not change the item.
  It answers with the edits as before and after text.
- Same route with `{ "action": "apply" }`: reads the stored proposal and calls `applyCorrection`.
  `applyCorrection` already refuses when the text changed. A proposal can be applied once.
- Same route with `{ "action": "reject" }`: deletes the proposal and logs an event.
- Roles: `admin` or `content`, as for the check.
- Cost: up to 2 rounds, each a full check. Keep `maxDuration: 300`. Rate limit: one proposal at a time per item.

### 4.3 Recheck is built in (rechecked)

- `correctArticle` returns `corrected` only when a full check on the edited text passes.
  The saved report holds the hash of exactly that text.
- Manual edits follow the same rule. A person edits the article, presses "Run check again", and a
  pass is tied to the new body hash. The history then shows fail, then pass, with a changed hash.
  The loop does not depend on the automatic fixer.

### 4.4 The loop status

Show one line in the Fact check panel, worked out from the event list:

| Status | Rule |
|---|---|
| Not checked | No fact-check event. |
| Problems found | The last check failed. |
| Fix proposed | A proposal exists and has not expired. |
| Fixed and passed | An earlier check failed, and the last check passed on a different body hash. |
| Passed first time | The first check passed. No problem was found. |

"Fixed and passed" must show the edits (before and after) and who approved them.

### 4.5 UI

- Panel: a timeline under the header (found, fixed, rechecked), with times and actors.
- Button "Propose fixes" when the check failed and the corrector can act. Show a reason when it cannot
  (section 3).
- A review dialog with each edit as before and after text, the source quote for a rewrite, and the
  buttons "Apply fixes" and "Reject". For `strict` items, the dialog is required. There is no auto-apply.
- After "Apply fixes", the panel shows the new report and the timeline. The status does not change:
  moving the article forward still goes through `assertFactChecked`.

## 5. Safety rules to keep

- The correction never changes status. Every move forward still calls `assertFactChecked`.
- `applyCorrection` writes `content:` keys. `lib/factcheck/status-writers.test.js` scans for such writes.
  List the new route there as `GATED` or `exempt` with a reason, or that test fails.
- Fail closed: any error gives `blocked` with the original text unchanged.
- The proposal is tied to the body and title hashes. A text change before apply gives `text_changed`.
- Add `profile` to nothing new: the report already records it. A change of category after a fix still
  refuses the report (`profile_changed`).

## 6. Steps

### Step 1: Read and confirm (read only) - DONE 2026-12-16
- [x] Read `planCorrection` (`correct.js` 221 to 335). Extra "needs a person" cases found beyond section 3:
      no report; no source packet; the report is not for this body or title; the report does not list
      every failed check; citation not compared; article too long to read in full; a citation by a
      different paper or a different journal and year; more than one reference line; a claim, number
      or title defect that does not match its sentence; a number with no sentence to match;
      no PubMed record to build a citation from. Each gives `blocked` with a reason string.
- [x] Event log: `auditLog` is uncapped, append-only and client-writable. Use `factCheckHistory` (4.1).
- [x] `status-writers.test.js`: a new file under `api/` that writes `content:` must be listed.
      The existing `fact-check.js` is `exempt`. A new route that calls `applyCorrection` writes the body,
      so it is NOT the same kind of writer: list it as `exempt` with the reason "writes the corrected
      text and the report, never the status", or as `GATED` if it can ever change status. It never does.

### Step 2: Tests first
- [ ] Use `test-writer` for the new route: propose, apply, reject, expiry, `text_changed`, wrong role.
- [ ] Negative controls that must fail: apply with an edited body; apply twice; apply an expired proposal;
      a proposal for another item id.

### Step 3: Server
- [ ] History events in `api/content/[id]/fact-check.js`.
- [ ] New route `api/content/[id]/fact-check-correct.js` (or a branch of the existing route, per the routing rules in `CLAUDE.md`).
- [ ] Slim form: no history detail for a caller who is not signed in.

### Step 4: UI
- [ ] Timeline, "Propose fixes" button, review dialog. No `alert()`. Errors in a `.callout.critical`.
- [ ] Look at it in `_harness.html` (`python scripts/build-render-harness.py`).

### Step 5: Review and deploy
- [ ] `code-reviewer` on the whole diff, `security-auditor` (the route writes article text), then deploy with `npx vercel --prod --yes`.
- [ ] Read the version on the script tag after deploy.

## 7. Order of work and dependencies

Phase 6 says a real model call has never run in production, and the key is not checked.
The fixer needs a working live model call. So do Phase 6 steps A and B first.
Without that, a "Propose fixes" button would only show `blocked`.

## 8. Decisions needed from Clifton

1. **Approval.** Recommended: a person approves every fix for `strict`. Option: allow auto-apply for `standard` and `light`.
2. **Who approves.** Recommended: `admin` and `content` roles, as for the check.
3. **Removals.** The corrector may remove a sentence. Recommended: show removals in a different colour and ask for a second click.
4. **Wrong paper and hero.** Recommended: always "needs a person". No automatic edit.
5. **History length.** Recommended: 20 fact-check events per item.
