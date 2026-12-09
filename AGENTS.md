# Ledgerly development

This is a native pnpm workspace. Read `README.md`, `replit.md` and
`docs/ledgerly-active-product-plan.md` for the current application and delivery
scope. Historical product plans and qualification records remain evidence for
their recorded versions.

Work in `artifacts/ledgerly`, `artifacts/api-server` and the shared `lib` packages.
Keep frontend and backend changes connected. Reuse native API clients and the
protected accounting services. Keep Clerk authentication, company isolation,
server-calculated money, audit history and protected posting boundaries intact.

Use synthetic records in the documented isolated development environment.
Preserve existing sample records during unrelated changes. Run focused checks
for the changed behavior and verify the relevant customer journey. Keep history
and frozen qualification evidence intact; do not force-push or automatically
merge, deploy or publish.

## Dynamic development queue

Use `docs/development/work-backlog.json`, derived from the owner's 18-priority
checklist, and `tools/development/work-queue/README.md`. Workers are interchangeable;
claim the highest-priority eligible task through the queue, never a permanent
product area. One coordinator owns integration, shared financial contracts and
schema changes. Default to at most two implementers, one independent reviewer
and one coordinator. Expand to six workers only for named ready independent
tasks with a documented expected benefit and sufficient publication capacity.
Read the durable coordinator checkpoint before starting a competing session.
Record tests and independent review before acceptance; a commit alone is not done.
Checkpoint/release blocked work and claim again. Never steal expired work leases.
Accounting, tax and payroll calculation engines are built in-house. Direct HMRC
and necessary external interfaces remain permitted within their existing authority.

Focus the primary implementer on one priority customer workflow through acceptance.
Use a second implementer for the next highest eligible independent launch dependency
when that contribution shortens delivery; do not defer all engines indefinitely
behind accounting polish. Resolve internal contracts and
file ownership before dispatch; recover and review existing candidates before
starting replacement work. Use compact task briefs and focused checks per change,
then one combined exact-source/build/typecheck and disposable PostgreSQL/restore
verification after integration. Independent review remains required.

Reserve capacity for durable checkpoints and clean shutdown. There is no duty to
fill all slots or use the full run window. Record credits per accepted workflow
only when measured, plus blockers, review wait and rework; mark unknown values.
Compare three runs without reducing the 92 source bullets, original priorities,
acceptance criteria or in-house accounting, tax and payroll scope.

Plan for one Replit implementer and one Codex implementer working together under
`docs/development/replit-worker-protocol.md`, plus an independent reviewer and
the single authoritative coordinator, when named ready work can use both safely.
Both providers can implement; Codex is not restricted to review. Keep at most two
implementers by default, nonoverlapping file leases and highest-eligible claims.
Prefer connected work on the same priority journey when the queue permits it;
otherwise use the next eligible independent task, useful review/prerequisite work,
or leave capacity idle. Never manufacture work or let an author self-approve.
Verify Replit control, immutable export and confirmed stop before dispatch. If
Replit is unavailable, Codex may continue safe eligible work under the same queue.
Replit must not initialise a competing queue or modify the running demo/database.
Prepared packets hold no claim. All provider work stays within a bounded run.

## One-time supplier prefill trial

This exception takes effect only after maintainer adoption on the sprint and the
project owner's explicit assignment of one named implementer. Record the name,
sprint base commit and isolated feature branch in the assignment. Before work
starts, the coordinator must verify read-only that no active claim, file lease
or in-flight work overlaps the paths below and reserve them exclusively in
worker dispatch for the duration of the trial. If exclusivity cannot be
established or maintained, stop and hand back. Only this assignment may proceed
without the usual highest-eligible queue claim and queue-backed file lease.
The trial grants no queue or checkpoint write authority.

The implementer owns only these paths for this assignment:

- `artifacts/api-server/src/services/documentIntake/extraction/supplierPrefill.ts`
- `artifacts/api-server/src/services/documentIntake/extraction/supplierPrefill.test.ts`
- `artifacts/api-server/src/services/documentIntake/service.ts`
- `artifacts/api-server/src/routes/documentIntake.ts`
- `artifacts/ledgerly/src/api/documentIntake.mjs`
- `artifacts/ledgerly/src/api/documentIntake.test.mjs`
- `artifacts/ledgerly/src/features/documentIntake/useDocumentIntake.jsx`
- `artifacts/ledgerly/src/features/documentIntake/CaptureReview.jsx`
- `artifacts/ledgerly/src/pages/AccountingDocumentForm.jsx`
- `artifacts/api-server/src/services/accountingDocuments/formBrowser.ts`
- `artifacts/api-server/src/services/accountingDocuments/integration.test.ts`
- `tools/accounting-flow/supplier-prefill-form-entry.jsx`
- `tools/accounting-flow/fixtures/SYN-PREFILL.pdf`
- `tools/accounting-flow/fixtures/SYN-PREFILL.jpg`
- `tools/development/check.mjs` (register the new check only)

Test the existing supplier bill and credit review before changing it. Limit
implementation to editable document-number and issue-date suggestions from
the original PDF or photo. Leave each unreadable field blank independently.
Keep the original accessible and its source date separate from the entered
date. Preserve user edits and deliberate clears across refresh or late
extraction. Defer duplicate warnings, email forwarding and report shortcuts.
Additional paths, parser or OCR dependencies, or an external service require
separate owner and maintainer approval. Do not send documents to external services.

Use synthetic PDF and photo bytes through the isolated browser review. Cover
readable and unreadable values for each field, an edited date and the link to
the original. Verify that review alone creates no draft and that explicit save,
including a retry, creates exactly one linked draft per document with zero
posted documents and zero journals. An independent reviewer must inspect the
final feature commit. Run full development CI on that source and include the
commit, review and run link at handback, or identify the blocker and outstanding
checks. The exception expires at the first handback, successful or blocked.
Further implementation requires fresh authority. Merge and deployment each
require explicit owner approval.

## Launch completion policy (owner approved 4 November 2026)

Optimise elapsed time and measured cost to the full launch, not agent occupancy,
commit count or test count. Use the milestone map in
`docs/development/product-completion-plan.md`; it groups the existing catalogue
and does not change its 92 bullets, original priority, dependencies or acceptance.
Before dispatch, settle internal engineering contracts and exact file ownership.
Bound large work into linked executable children only when necessary; partial
code stays pending and must identify the next step and parent closing evidence.
A launch milestone requires the connected customer workflow on the integrated
source, independent review, financial/security/recovery gates and applicable
isolated browser demonstration. Do not call contracts or fixtures complete engines.
After three runs compare accepted workflows, remaining launch dependencies,
rework and measured usage. If only prerequisites advanced, record why and change
the next executable assignment. Unknown cost and duration remain unknown.
Replit capability checks have a five-minute limit per run unless new evidence
justifies more; unavailable Replit never stalls ready Codex work. No demo changes,
external actions, owner gates or release authority are added by this policy.

## Simplified delivery (owner approved 10 November 2026)

Use one implementer (prefer Replit when controlled isolated execution is actually
available) and root performing coordination/review/integration. Use a separate
reviewer for financial/security implementation; do not self-approve. Extra workers
are optional only for named independent work that shortens delivery. Preserve the
single queue, fencing, file leases, exact-source tests and owner gates. Measure
accepted customer journeys, elapsed time, rework and actual usage, not occupancy.

## Owner-approved efficiency trial — 16 November 2026

Use at most two independent implementation tracks, not permanent departments:
normal highest-eligible connected accounting work, and the highest eligible
`tax-payroll` prerequisite via CLI `claim` with `track: "tax-payroll"`.
The second-track exception is owner approved; dependencies, approval, file
leases and priority within the track are unchanged. No third implementation
track. Verify provider controls before dispatch; unavailable Replit does not
block eligible Codex work. Move qualified tax/payroll specifications and fixtures
into actual calculation implementation as their existing dependencies permit.

A submitted bounded integrated scenario can use coordinator `accept-outcome`
with independent matching-commit evidence, stable outcome ID, parent criterion
indices, remaining work, next action and stopped-author attestation. This releases
review ownership and records child acceptance while leaving the parent pending.
Never reject/recover merely to record successful partial delivery. Full parent
acceptance still requires every original criterion and existing financial,
security, browser and exact-source restore gates. `current-view.mjs` derives
current task/evidence/blocker status without deleting historical records.

Weekly compare accepted integrated scenarios, elapsed delivery/review/blocker time,
first-pass review, avoidable failures, actual tax/payroll advancement and measured
provider cost (unknown when unavailable). Do not use occupancy, commits or test
counts as completion. Reuse passing evidence only for matching source/configuration;
retain full combined integration gates. No merge/deploy authority is added.
