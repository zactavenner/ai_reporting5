# Reporting 5.0 historical integrity audit

**Superseded scope/status:** This is the original audit snapshot. Zac's clarified 17-client scope, subsequent verified repairs and current remaining differences are in [the follow-up](reporting-integrity-17-client-followup-2026-12-12.md). The four excluded clients require no targeted remediation.

**Checked:** December 12, 2026. Historical window: January 1–December 11, 2026. Active roster was queried dynamically: **21 clients**.

## Result and limits

Shared safeguards are deployed, 93 reporting tests pass, and one independently corroborated AMT historical field was repaired with retained previous values. **The incident is not fully resolved.** Historical differences remain; neither a complete upstream replay nor authenticated/public UI verification was completed. No mass deletion, source remapping, access-control change, frontend publication, external communication or calendar action occurred.

## Confirmed causes in the existing implementation

1. **Competing CRM date calculations and destructive rebuilding.** GHL's historical recalculation deleted stored daily rows and reconstructed them with separate calculations. Other sync/recalculation paths used their own date/field logic. Shared materialization now reads the existing canonical `v_daily_funnel_day`, retains spend separately, never deletes missing days, and stores prior aggregate values before changes. The canonical view is local evidence, not proof of upstream completeness.
2. **One ad account could overwrite a client total.** Meta sync wrote daily metrics while processing an individual account. Account selection also truncated legacy lists or failed to give explicit roster exclusions precedence. Reporting now resolves client-scoped enabled accounts consistently; single-account writes cannot replace multi-account totals.
3. **Incomplete reads looked successful.** Local report queries had fixed row limits; Meta pagination could stop on its API budget; Sheets could return a partial snapshot after a tab failure. Updated paths fully paginate or fail, retain cached snapshots with their original freshness timestamp, and expose partial/error status rather than marking a partial sync healthy.
4. **Sheet and public report mixing.** Sheet Stats overlaid Meta-derived leads onto mapped sheet lead counts. It now uses the client's existing full sheet mapping and reporting-sheet selection without the overlay. Existing mapped-tab authority and same-day row summation remain intact.
5. **Boundary weeks and ratios.** Weekly queries omitted days whose Monday was outside the requested year/range. Performance charts now group range-clipped daily rows; ratios are calculated from summed counts/spend, not averaged daily ratios. Reconciliation includes boundary-week fringe days.
6. **Historical capital events inferred from current stage.** HubSpot sync could zero historical funding after a stage change and use a deal's creation date as funding date. It now preserves prior event dates and funding when the current stage is not funded; missing event evidence is not replaced with creation date. This is a forward safeguard, not a verified restoration of past HubSpot records.
7. **Reconciliation itself used a competing source.** Internal reconciliation compared aggregate records using separate dates/definitions. It now compares the existing canonical daily source against stored days and flags unknown clients rather than treating absent history as zero.

## Exact changed areas

- New `supabase/functions/_shared/reportingIntegrity.ts`: complete local reads, reporting dates, enabled Meta-account resolution, complete Meta pages, single lead-action selection, historical capital preservation and audited canonical materialization.
- `recalculate-daily-metrics`, `sync-ghl-contacts`, `sync-hubspot-contacts`, `sync-client-data`: shared CRM materialization instead of independent historical rebuilds; write failures propagate.
- `sync-meta-ad-spend`, `sync-meta-ads`, Meta branch of `sync-client-data`: complete pages, client account scope, no one-account-as-client-total overwrite; partial sync state retained.
- `_shared/weeklyReport/model.ts`: full report pagination and existing funded-report hold/override view; ad lookup batches without the former 500-ID cap.
- `fetch-sheet-metrics`: batched tab reads; reject failed/incomplete tab batches; retain original cached timestamp and stale state.
- `daily-accuracy-check`, `run-reconciliation`: canonical date/field comparison, unknown-source handling and guarded recent repair using existing audit infrastructure.
- `src/lib/performancePeriods.ts`, `useClientPerformance`, `SheetStatsTab`: daily-based period aggregation, boundary handling, weighted ratios, existing sheet mapping, removed Meta overlay.
- Regression tests and `vitest.reporting.config.ts`; architecture rules in `AGENTS.md`.

Historical downward corrections are withheld pending independent source verification. Audited writes are incremental rather than one transaction covering a whole client's history; a later batch failure can leave earlier audited batches completed and reported as partial. No claim of atomic full-history replacement is made.

## AMT specifically

For January 1–December 11, the existing mapped record tabs returned:

| Metric | Sheet record-tab total |
|---|---:|
| Ad spend | $29,355.56 |
| Leads | 473 |
| Calls | 144 |
| Showed | 67 |
| Committed | 6 / $400,000 |
| Funded | 2 / $200,000 |

The SCORECARD-26 formula summary showed **475 leads / 146 booked calls**, so the sheet itself disagrees with its dated record tabs. This was not silently reconciled or remapped.

**Verified repair:** September 21, 2026, `daily_metrics.calls` was 0; both the dated sheet and canonical call source said 4. A scoped conditional update changed only that field to 4. The complete prior aggregate row and evidence were retained in `sync_logs` under `reporting_verified_repair`. Readback confirmed **calls=4**, canonical count=4 and one retained audit. Repeating the same conditional operation makes no further change. Other metrics, contacts and spend were untouched.

There are still **25 stored CRM days** differing from the canonical source after this repair. These are not all proven errors: several compared sheet dates/counts disagree with canonical rows, so broad backfill was withheld.

## Active-client coverage and remaining status

“Sheet series agrees” means the returned dated series sums to its returned totals; it does **not** prove that all original upstream records were captured or that sheet formulas agree. Differences below compare existing stored CRM daily fields with the canonical local view on overlapping dates; they exclude spend and missing canonical days. Zero differences is not proof of complete history.

| Active client | Sheet check | Remaining differing CRM days | Latest spend/source status |
|---|---|---:|---|
| 310 Capital | 41 dated days; series agrees | 0 | Spend success; funded tab has no usable dated rows |
| AMT Capital Fund 3 | 102 days; series agrees; formula/record mismatch above | 25 | Latest account blocked as disabled; one verified calls repair |
| Clear Summit Investments | 141 days; series agrees | 0 | Spend success; some mapped tabs lack dated rows |
| Clever Capital Fund 3 | 174 days; series agrees | 122 | Spend success; historical source differences withheld |
| Downsteam Fund | No reporting sheet configured | 0 | No spend run; missing source history; unknown |
| Five Winds | 58 days; series agrees | 0 | Latest spend success; several mapped tabs lack dated rows |
| HPA - AI Capital Raising | 310 days; series agrees | 181 | Spend success; historical source differences withheld |
| HRT | 201 days; series agrees | 60 | Spend success; historical differences withheld |
| InjuryPro Capital | 208 days; series agrees | 122 | Latest spend permission error; historical differences withheld |
| Investing With Purpose 2026 Fund | 24 days; series agrees | 26 | Invalidated saved login; daily spend unverified; $1,711.86 sheet spend is not proof of a healthy daily pull |
| JJ Dental | 345 days; series agrees | 128 | Spend success; CRM error; CRM repair blocked |
| Legacy Capital | 345 days; series agrees | 250 | Spend success; historical differences withheld; included because still active |
| Newgard Development Group | 72 days; series agrees | 11 | Spend success; call-date differences remain; funded tab lacks dated rows |
| NorthStrive® | Readable sheet, **0 usable dated days** | 0 | No spend run; all mapped KPI history unknown, not verified zero |
| NRGX | 35 days; series agrees | 0 | Spend success; funded tab lacks dated rows |
| Paradyme | 343 days; series agrees | 239 | Latest spend success; substantial historical coverage/differences remain |
| PAVE | 237 days; series agrees | 158 | Spend success; historical differences withheld |
| Redeem Investments / Redemption MRE Income Fund, LLC | 73 days; series agrees | 2 | Spend success; historical differences withheld |
| retireatlas.com | No reporting sheet configured | 0 | CRM not configured; no spend run; history unknown |
| Texas State Oil | 255 days; series agrees | 151 | Spend success; historical differences withheld |
| Titan Management Group | 319 days; series agrees | 224 | Spend success; historical differences withheld |

**19/21 sheets were readable; 18 contained usable dated rows.** Missing canonical days exist across clients and were preserved, not zeroed or deleted. Latest spend status describes the latest available log (December 11 where present), not a fresh live verification of every account through Meta. No HubSpot source was connected in the inspected active roster, so live HubSpot history remains unverified.

## Tests and deployment

- **93 tests passed in 9 files.** Covered timezone/day boundaries, year-boundary weeks, weighted ratios, repeated sync, retained previous values, audit failure, incomplete upstream pages, duplicates, Meta aliases, current-stage versus historical capital dates, client account isolation, mapped sheets and existing report definitions/attendance rules.
- Changed main sync/reconciliation functions passed local Deno checks. `sync-meta-ad-spend` local dependency checking encountered a Deno npm/JSR resolution problem; its cloud deployment succeeded, but that is not a live Meta execution test.
- Deployed: `fetch-sheet-metrics`, `recalculate-daily-metrics`, `sync-ghl-contacts`, `sync-hubspot-contacts`, `sync-client-data`, `sync-meta-ads`, `sync-meta-ad-spend`, `daily-accuracy-check`, `run-reconciliation`, `weekly-client-report`, `client-report-review`; dependent `sync-meta-ads-daily` and `audit-client-accuracy` were also deployed. No frontend publication or schedule timing change.
- Live `fetch-sheet-metrics` reads completed for the dynamic roster; AMT repair was read back from production. Preview logs reported build OK. Browser opened the password gate without runtime errors; protected reporting flows were not tested through the gate.

## Remaining decisions and evidence

1. **Wider backfill is not complete.** Needs independently matching dated source records, especially wherever sheet, canonical and stored data disagree. Do not authorize a mass rebuild merely from the mismatch counts above.
2. **Source access remains missing:** IWP login, InjuryPro permission failure, JJ Dental CRM error; Downsteam, retireatlas and NorthStrive lack usable source evidence.
3. **Missing versus zero is not yet uniform in every UI.** Failed batches and absent canonical days are guarded; however legacy sheet parsing still returns numeric zeros for mapped tabs with no usable dated rows and supplies warnings. Those values must be treated as unknown, not certified zero. A per-field nullable rendering change across all existing report consumers was not completed here.
4. **All protected/public screens and production frontend changes need verification/publication.** Access was not bypassed and no passwords were guessed. Server fixes are deployed; source frontend changes are saved but not published.
5. **Complete historical upstream coverage is unknown.** This audit used live sheet reads, stored integration logs and source/schema inspection; it did not re-fetch all GHL/HubSpot/Meta historical records or run a complete historical repair for every client.

No PII or secrets are included in this report.