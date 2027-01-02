# Creative Desk (Jan 2)
- [x] Private review page /creative-desk, creative-desk function and isolated creative_desk_* tables; frontend not published.
- [ ] Waiting on owner approval: close the sign-in weakness (agency_members is publicly writable; verify-password accepts a hardcoded password), which weakens every admin-only page including Creative Desk.
- [x] Workstation made its first signed status check against the live function (Jan 2, 07:18 UTC).
- [x] First real performance report and creative submission received (Jan 2).
- [x] Work requests (queue for the workstation), media-plan acknowledgement, client/hold status for the workstation, clearer performance labels; function deployed, frontend not published.
- [x] Owner confirmed paused clients stay blocked (all non-active clients are blocked).
- [x] Signed lead form check for the workstation, Stories / Reels draft shape, release status labels; function deployed, frontend not published.
- [x] Desk locked to the two pre-existing admins; one-time release codes for media plan approvals; function deployed, frontend not published.
- [ ] Waiting on the workstation: first real release code registration.
- [ ] Waiting on the workstation: first real claim and finish of a work request, and first real lead form check.
- [ ] Waiting on the owner: publish before /creative-desk exists on reporting.highperformanceads.com.

# Composio for Meta reporting (Dec 28)
- [x] Composio-first reading for daily spend, health, backfill, audit and dashboard ad syncs; saved access as per-account fallback; tests (118 passing).
- [x] Lock the old Composio bridge to administrators.
- [x] Two-day rolling re-check in the morning report run; December 1-27 re-checked (318 rows corrected, prior values kept).
- [ ] Waiting on COMPOSIO_API_KEY (Project Settings → Secrets): then verify every mapped account through Composio.
- [x] Investing With Purpose older account 1830144494702222 counted again (Zac asked for all ad spend in the sheets).
- [x] December 1-27 spend written to 17 client FB Spend tabs and read back; prior rows kept in /mnt/documents/.lovable/fb-spend-sheet-backup-2026-12-28.json. JJ Dental excluded; Ascend has no access.
- [ ] Sheets only get the morning pull: the two-day re-check updates stored spend but not FB Spend tabs (offered, awaiting answer).
- [ ] Daily spend was switched on for Investing With Purpose and Ascend after the Dec 28 morning run; check the first pull after the Dec 29 run.
- [ ] Waiting on client Meta admins: partner "view performance" access for InjuryPro 1764715774596192, Ascend 1775642853533170, Land Value Alpha 687542664051992, Blue Capital 478773718246380.

# Meta reconnection and historical follow-up (Dec 12)
- [x] Confirm actual audit vs reporting credentials and sanctioned connection access.
- [x] Unify account-scoped reporting/audit reads with bounded retries and preserve history on failure.
- [x] Verify all 17 clients: 24/25 mapped accounts accessible, 16/17 complete; InjuryPro has one denied account.
- [x] Apply and read back 139 positive spend corrections with exact Meta/sheet agreement and retained prior rows.
- [x] Finish audited positive campaign-spend backfill: 6,170 rows, 141 retained audit batches, 6,170 independent database readbacks; 139 daily spend fields also read back.
- [ ] Full certification remains blocked by disputed/missing sheet and CRM evidence, one InjuryPro account, and HPA history before December 2023.
- [x] Check 15 public yearly reports against actual sheet totals and chart presence; PAVE/Clear Summit and private reports require existing sign-in.
- [ ] Restore the denied InjuryPro mapped account (requires its Meta owner to grant ads_read); ordinary tokens work elsewhere, IWP uses Zac’s authorized connection.

# Roadmap — All-active-client historical integrity (Dec 12)
- [x] Audit live schema, source coverage, report readers, sync writers and scheduled reconciliation dynamically (21 active clients).
- [x] Fix confirmed shared reporting defects and add regression tests (93 passing; deployed functions).
- [x] Compare accessible sheets, including AMT; document every active client's status in docs/reporting-integrity-audit-2026-12-12.md.
- [x] Apply the independently verified AMT September 21 calls-only repair with retained previous values; read back calls=4 and one audit.
- [x] Complete the evidence-backed positive historical backfill for the 17-client scope; retain previous values and verify every updated field.
- [x] Apply Zac's four exclusions to targeted audits/recalculation; reconcile the remaining 17 clients and check all 513 old auto_fixed flags against current rows.
- [x] Apply 20 recent independently corroborated fields and 654 positive historical fields, retaining prior rows and reading back every corrected field.
- [ ] Remaining historical corrections: independent sheet/canonical disagreement, inferred zeros, missing evidence and capital-only counts withheld.
- [ ] Verify signed-in reports and the two protected public reports end to end: requires existing dashboard/PAVE/Clear Summit access; 15 public yearly reports checked.
- [ ] Verify remaining live CRM historical completeness and disputed source dates; Meta live reads work on 24 of 25 mapped accounts, with one InjuryPro permission blocker. The four excluded clients need no remediation.

# Roadmap — Sheet reporting accuracy (requested Dec 8)
- [x] Make mapped client-sheet KPI tabs authoritative and sum same-day campaign rows.
- [x] Verify AMT Ad Spend, Leads, Calls, Showed, Committed and Funded against its scorecard.
- [x] Check the shared reader against Newgard's standard-template sheet and verify all six November totals.

# Roadmap — Setter rebuild (molded from PPS - Setting)

# Meeting live transcription
- Done: live meeting captions use tinyasr on-device; 10 tests pass and the real engine/model started in Chromium.
- Done: shared live captions below Huddle and weekly meeting buttons, with microphone and participant capture indicators.
- Done: recognition lifecycle and shared-audio routing tests; desktop/mobile caption panel checked with simulated recognition.
- Open: verify real speech in a live meeting; the tinyasr engine/model and a silent live session were checked, but speech accuracy has not been tested.

## Done
- Phase 1: Script & coach panel (client/agency scripts, objection replies), hot-lead flag + Hot queue tab, hotkeys 1–7 / H.

- Phase 2: Script editor (Setter → Scripts), per-client or agency default.
- Phase 3: Lead memory (facts/objections) on each lead.
- Phase 4: Twilio ring-me-then-lead call with live transcript feeding the coach.
- Phase 5: Unified Inbox (Setter → Inbox) with per-member unread.

## Open
- Verify a real live call end-to-end (needs a setter to place one).
- AI caller writing into lead memory.

# Roadmap — Client Reporting (Analytics → Reporting)
## Done
- Artifact-style report for every active client with date picker, sheet-style daily table, raise bar, commitments/funded, creatives, attention.
- AI review + agent tools (get_client_report / post_report_review) + team notes.
- Menu renamed to "Reporting"; setup & weekly delivery moved to a secondary view.
## Open
- Agent tools go live only after publishing (MCP).
- Booked/funded counts differ from the GHL pipeline for some clients (e.g. InjuryPro) — needs sync review.

# Roadmap — AI Influencer Studio (Content → AI Influencers)
## Done
- Four-stage studio: reference clip cut + pacing, raw-iPhone character + 6-view turnaround roster, word-for-word script lock, motion-swap / character-only render → Creatives.
## Open
- Wan 3.0 and Seedance 2.5 need admin approval to be enabled for spending (only Seedance 2.0 is enabled).
- First paid end-to-end render not yet run.

## Huddle client walkthrough (requested Dec 3)
- [x] Live-proposed tasks per client, approved before switching (due tomorrow, auto-assigned)
- [x] "AI Summary of Client" card at the bottom of each client
- [x] Primary offer as the AI's source for offer confirmation, with a quick pitch-deck preview
