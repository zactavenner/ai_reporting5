# Reporting integrity: clarified 17-client follow-up

## Scope and result

Zac excludes **Downsteam Fund (Downstream Fund), JJ Dental, NorthStrive®, retireatlas.com** from targeted reconciliation/backfills. Their daily reporting fingerprints were identical before and after this work and each had zero targeted repair audits. Normal global readers and ingestion remain unchanged by this scope rule.

The dynamically checked roster contains **21 active clients, 17 eligible**. All 17 existing mapped sheets were readable, contained dated rows, and their returned daily series summed to their totals for January 1–December 11, 2026. This is arithmetic/source-read coverage, not certification of complete upstream history.

**674 independently corroborated fields were repaired this follow-up:** 20 recent fields, then 654 positive historical fields. Every update was client/date/field-scoped, required the current stored value to equal its retained baseline, and required the canonical event source to equal the independently read mapped-sheet value. Full prior daily rows and evidence were retained in `sync_logs`. Final readback found **674/674 expected values retained, 674/674 previous values retained, zero original-value guards still matching**, so repeating the conditional operations would not reapply them. The earlier AMT September 21 repair is additional, not included in 674.

No leads, calls, investor source records, spend, mappings, calendar settings or communications were changed. Capital-only candidates, inferred zero historical candidates and sheet/canonical disagreements were withheld in the wider pass. The earlier 20-field pass includes two Legacy zero-call dates corroborated by both dated sheet and canonical source; all 654 wider-pass replacements are strictly positive counts.

## Independent 513-entry baseline

The last-30-day query reproduced **513 discrepancy entries, all flagged `auto_fixed`** across these 17 clients.

- Before this follow-up: **475** entries agreed with the current canonical/local daily fields, **37** still differed, **1** had unavailable matching evidence.
- After the corroborated repairs: **492** agreed, **20** still differed, **1** remained unknown.

These are log-entry counts, not unique dates or independent proof of an upstream repair. The old flags were not rewritten or treated as proof. Agreement now can reflect subsequent source changes. New automatic accuracy checks are audit-only, write `auto_fixed:false`, expose incomplete evidence and do not overwrite historical rows based solely on a second local view.

## Confirmed additional shared defects and exact fixes

- `daily-accuracy-check`, `run-reconciliation` and `recalculate-daily-metrics` filter targeted clients through `reportingRemediationAllowed`; the rule excludes both spellings of Downstream and the registered-mark variant of NorthStrive. Explicit requests for excluded clients return skipped with no record mutation.
- `daily-accuracy-check` previously materialized any mismatched local source automatically. It now audits only; independent source evidence and retained previous values are prerequisites for historical repairs.
- `run-reconciliation` previously compared totals across different date coverage and could let offsetting wrong date buckets cancel out. Shared `compareReportingDays` compares only supported date/field pairs, records incomplete dates as unknown, and flags mismatched days even when their total delta is zero. Spend is omitted from this CRM-only comparison because the local sparse view cannot certify all enabled-account coverage.
- Calendar audit windows now use local yesterday and calendar shifts; monthly windows include the proper completed month at month boundaries. Canonical numeric nulls are rejected instead of coerced to zero.
- The three reconciliation/materialization endpoints now reuse the unchanged `authorizeOperator` boundary and SDK CORS plus `x-dashboard-token`. The existing reconciliation hook sends the existing dashboard admin identity instead of a publishable key alone. Trusted service callers remain supported. This does not create users, alter access policies, public links or the password gate.
- Existing shared source/date/pagination, sheet mapping, multi-account, ratio and retained-history improvements from the original audit remain in place. No unrelated features were modified.

## Per-client reconciliation status after repairs

Remaining days count distinct **overlapping** stored/canonical dates with differing Leads, Calls, Showed, Committed or Funded counts. Missing canonical days are listed separately, preserved intact and not counted as verified zero. These counts exclude spend, dollars and reconnect metrics, which must not be inferred to be verified.

| Eligible active client | Fields repaired this follow-up | Remaining differing historical days | Remaining differing days Nov 12–Dec 11 | Stored days without canonical evidence |
|---|---:|---:|---:|---:|
| 310 Capital | 0 | 0 | 0 | 34 |
| AMT Capital Fund 3 | 8 | 17 | 0 | 30 |
| Clear Summit Investments | 0 | 0 | 0 | 197 |
| Clever Capital Fund 3 | 13 | 115 | 0 | 8 |
| Five Winds | 0 | 0 | 0 | 288 |
| HPA - AI Capital Raising | 52 | 153 | 0 | 20 |
| HRT | 28 | 29 | 3 | 138 |
| InjuryPro Capital | 39 | 109 | 8 | 53 |
| Investing With Purpose 2026 Fund | 0 | 26 | 0 | 214 |
| Legacy Capital | 158 | 155 | 6 | 4 |
| Newgard Development Group | 4 | 7 | 0 | 242 |
| NRGX | 0 | 0 | 0 | 36 |
| Paradyme | 135 | 188 | 0 | 2 |
| PAVE | 60 | 113 | 0 | 19 |
| Redeem Investments / Redemption MRE Income Fund, LLC | 1 | 1 | 0 | 55 |
| Texas State Oil | 61 | 118 | 0 | 94 |
| Titan Management Group | 115 | 161 | 3 | 21 |

Thirteen of 17 have no remaining differences on overlapping recent dates for the five listed counts. This does **not** establish complete historical accuracy. All 17 mapped sources remain sheet-backed; the repairs did not change that source selection.

## AMT specifically

The fresh mapped-sheet check again returned **$29,355.56 spend, 473 leads, 144 calls, 67 showed, 6 commitments and 2 funded**. The earlier known amounts were $400,000 commitments / $200,000 funded. The previously observed SCORECARD-26 formula summary disagrees with its record tabs at 475 leads / 146 calls; no formula or mapping was changed.

Eight additional positive call-date fields agreed independently with the dated sheet and canonical source and were repaired: September 13 and 23; October 1, 4, 9, 11, 13 and 19. September 21 had already been repaired in the original turn. Seventeen historical overlapping CRM days remain different; there are no differences on overlapping recent dates in this five-count comparison. Missing source days, other metrics and sheet-internal differences remain unknown/unresolved.

## Repair audit and reversal

Repair records use existing `sync_logs.sync_type='reporting_verified_repair'` and these nonsecret incident keys:

- `reporting-integrity-17-2026-12-12`: 20 recent fields, 20 retained daily audits.
- `reporting-integrity-17-history-2026-12-12`: 654 historical fields, 601 retained daily audits.

Each record contains `previous`, `proposed`, date, field evidence and sheet-read timing. Reversal must restore **only the keys in `proposed`**, from `previous`, and only if the current field still equals that proposed value; otherwise pause for review to avoid overwriting a later legitimate sync. Do not restore entire rows or delete records. No reversal has been executed.

## Verification and deployment

- **102 reporting tests passed in nine files.** Added tests cover all excluded names, dynamically eligible clients including AMT, missing evidence, offsetting date errors, local month/week boundaries and rejection of null canonical counts. Existing tests retain repeated-sync, audit-failure, client isolation, Meta pagination/aliases, attendance, mappings, capital dates and summed-ratio coverage.
- The three changed edge functions passed Deno checks in an isolated temporary folder. A first local auto-install changed SDK resolution and caused unrelated type errors; restoring the project's frozen dependencies returned preview checks to **build OK**, with no dependency/lockfile changes.
- Deployed **daily-accuracy-check, run-reconciliation, recalculate-daily-metrics** with receipts. All three reject invalid-token calls with **401**, before any writes. Browser preflight for the dashboard-token header returned **200** and allowed that header. The successful authenticated endpoint flow was not exercised because no verified operator session was available in this tool session.
- All 674 production fields were read back, all previous values retained, and excluded-client fingerprints unchanged. No mass deletion, migration, secret change, outreach, frontend publication or schedule timing change occurred.

## Still open, with precise blockers

- **Complete historical accuracy is not certified.** Remaining sheet/local disagreements, missing source days, capital-only/zero candidates and unverified account/date coverage need independent evidence, not permission for a blind overwrite.
- **Live provider completeness remains unknown.** This follow-up read mapped Sheets and live database records/logs; it did not re-fetch all historical Meta/GHL/HubSpot pages. IWP's invalidated spend login and InjuryPro's previously recorded permission failure still need service-side resolution. HRT showed a CRM error during final inspection; several other CRM statuses changed during the audit, so status alone is not proof of completeness.
- **Legacy missing-sheet fields still produce numeric zeros with warnings.** They are not certified zeros; a uniform nullable rendering change across all consumers was not made here.
- **Protected/public reporting UI verification and frontend publication remain pending.** No access bypass or password guesses occurred. The saved reconciliation hook change is not published; server endpoints are deployed.

The excluded four clients have no remaining targeted remediation tasks under Zac's clarified scope.