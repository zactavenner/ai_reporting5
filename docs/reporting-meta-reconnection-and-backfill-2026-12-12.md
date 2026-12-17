# Meta reporting diagnosis and verified historical backfill

## Result and cutoff

The historical repair cutoff for this incident is **December 11, 2026**. Work began December 12; the final independent database readback was performed December 17. Later daily reporting dates are not certified by this historical pass.

**Full historical reporting accuracy is not certified.** This pass restored the actual Meta reporting read path, performed scoped positive-spend repairs, and preserved missing or conflicting evidence rather than converting it to zero.

- 17 dynamically eligible active clients; Downsteam/Downstream Fund, JJ Dental, NorthStrive®, and retireatlas.com excluded from targeted repair.
- Initial live check: 24 of 25 enabled/mapped accounts readable; 16 clients had complete mapped-account access. InjuryPro had one denied account.
- 139 existing `daily_metrics.ad_spend` fields corrected only where live Meta totals for every mapped account and the client's mapped FB Spend tab agreed exactly to the cent. All replacements were positive. Every full prior row and proposed field was retained atomically in `sync_logs`.
- 6,170 positive campaign-day records inserted or updated in `ad_spend_daily`, after complete account-daily and campaign-daily Meta reports agreed for each date across all mapped accounts. 141 audit batches retained the previous row or explicit prior absence.
- Final independent readback: 6,170/6,170 campaign spend values match their retained proposals, no missing repaired rows, 6,170/6,170 previous rows/absence markers retained; 139/139 daily spend fields and prior values retained.
- Zero incident repair audits for the four excluded clients. Their normal ingestion was not disabled. No CRM source records, sheets, account mappings, tokens, ACLs, schema, campaigns or client communications were changed by this pass.

## Confirmed credential diagnosis

The old `audit-client-accuracy` Meta check used only `META_SHARED_ACCESS_TOKEN`, Graph v20, the primary account and the first report row. It did not test the per-client credential used by daily reporting or account-roster coverage. The shared credential returned HTTP 401, OAuth code 190 / subcode 460. This explains why that audit reported invalidated sessions for every client; it does **not** establish that all per-client credentials were expired.

Actual live checks showed the saved client credential working for 16 clients. IWP had no saved ordinary credential and used the invalid shared fallback before this change. Zac's sanctioned Meta connection successfully read its enabled **IWP v2** account. The centralized `meta_token_state` credential also returned invalidated authorization during the source checks; its old `last_status=ok` was not accepted as current proof. No credential was copied, migrated, cleared, regenerated or rotated.

The disabled/disconnected IWP v1 mapping was preserved and not included as a newly enabled account. Its older sheet history was not zeroed merely because the current v2 account has a different delivery period. No system-user credential was present in the dedicated per-client storage at initial inspection.

InjuryPro's additional mapped account, **account ID 1764715774596192**, returned HTTP 403 / Meta code 200: the account owner has not granted `ads_read` or `ads_management`. Its account name was unavailable. This client was withheld from the campaign backfill because all mapped-account coverage could not be established. Its three readable accounts were checked but not treated as a complete client total.

## Scope and exact repaired dates

Campaign rows are distinct campaign/account/date records, not distinct dates and not spend totals. Dates below are the first and last changed record, not assertions of delivery on every intervening day.

| Client | Daily spend fields corrected | Campaign-day rows changed | First changed campaign date | Last changed campaign date |
|---|---:|---:|---|---|
| 310 Capital | 1 | 31 | 2026-10-26 | 2026-12-10 |
| AMT Capital Fund 3 | 0 | 141 | 2026-08-28 | 2026-12-10 |
| Clear Summit Investments | 10 | 146 | 2026-01-01 | 2026-12-11 |
| Clever Capital Fund 3 | 7 | 239 | 2026-06-20 | 2026-12-11 |
| Five Winds | 32 | 62 | 2026-09-10 | 2026-12-11 |
| HPA - AI Capital Raising | 47 | 632 | 2023-12-11 | 2026-12-11 |
| HRT | 5 | 892 | 2026-01-01 | 2026-12-11 |
| InjuryPro Capital | 0 | 0 — withheld | Not applicable | Not applicable |
| Investing With Purpose 2026 Fund | 0 | 7 | 2026-12-04 | 2026-12-11 |
| Legacy Capital | 4 | 1,078 | 2025-11-12 | 2026-12-11 |
| Newgard Development Group | 0 | 142 | 2026-09-01 | 2026-12-11 |
| NRGX | 0 | 61 | 2026-11-09 | 2026-12-11 |
| Paradyme | 0 | 1,550 | 2025-12-10 | 2026-12-11 |
| PAVE | 1 | 334 | 2026-07-28 | 2026-12-11 |
| Redeem Investments / Redemption MRE Income Fund, LLC | 0 | 49 | 2026-09-15 | 2026-12-10 |
| Texas State Oil | 32 | 432 | 2025-11-27 | 2026-12-11 |
| Titan Management Group | 0 | 374 | 2026-02-11 | 2026-12-11 |
| **Total** | **139** | **6,170** | | |

The 139 daily-field corrections span January 10–November 18, 2026. Other Leads, Calls, Showed, Committed and Funded values were not rewritten by this pass. Earlier separately verified reporting repairs remain documented in the original follow-up.

## Source comparisons and limits

Initial January 1–December 11 comparisons found **1,201 missing positive account-days** and **1,435 differing positive account-days** in the campaign-spend store across readable accounts. The latter includes 153 InjuryPro account-days whose client-level backfill was withheld. These are account-day comparisons, not 6,170 campaign rows or independently verified CRM discrepancies.

For the 16 clients with complete account access, **2,029 stored daily spend dates differed from current Meta totals** before this pass. Only the 139 positive replacements independently corroborated by the mapped sheet were applied to daily metrics. Current account-roster changes and conflicting sheet history are not grounds to blindly replace the remaining daily values.

All 17 mapped sheets were read using the production report reader for January 1–December 11, with mapping warnings retained. This did not certify every missing tab as zero. Source-internal disagreements, missing dated rows, old/disconnected-account history, and capital-stage evidence remain review-only.

The backfill made 246 scoped window decisions: 244 completed windows, one InjuryPro exclusion for incomplete access, and one HPA source failure at November 2023. HPA's older source request returned HTTP 400 and was not retried or converted to zero; earlier history remains unverified. Empty successful windows did not delete or zero stored campaigns.

## Shared protections and administrator status

- `_shared/metaReporting.ts` accepts only GET account/insights targets belonging to the client's enabled reporting roster. It tries the existing per-client system/ordinary choice, configured centralized/shared fallback, and the sanctioned connection only on authorization/access failure. Provider permission checks remain authoritative for each account.
- Shared failures are cached within a run; auth/permission errors are not retried. Temporary failures get one bounded backoff retry. Long or unspecified rate-limit cooldowns stop the operation instead of creating a retry storm.
- Account and campaign pagination rejects failed, incomplete, repeated or conflicting pages and untrusted pagination targets. Database pagination advances by actual returned rows until a successful empty read, including lower server caps.
- `audit-client-accuracy` and daily spend use the same account-scoped read path; the audit no longer triggers automatic remediation from a comparison alone.
- Saved historical spend remains intact on authentication, permission, pagination or source failure. Audit failure blocks the corresponding backfill write.
- Data Health has a read-only **Check Meta access** control. It separates accessible/unavailable source status from numeric reporting values. Daily sync writes integration health and preserves its last successful timestamp on failure.
- Expiry metadata is checked once per selected direct credential during health/daily reads, with a seven-day warning where Meta reports an expiry. Missing or managed-connection expiry remains unknown, not “never expires.” Revocations can still occur before a reported expiry; daily failure status is therefore also required.
- Operator authorization is the unchanged `authorizeOperator` boundary. The new incident diagnostic/backfill endpoints also accept the already configured internal service secret, never a publishable key alone. Backfill defaults to dry-run, limits a request to a completed 31-day window, and excludes the four clients server-side.

## Audit and rollback readiness

- Daily spend: `sync_logs.sync_type='reporting_verified_repair'`, incident key `meta-reporting-verified-spend-2026-12-12` — 139 retained full previous rows and field-specific proposals.
- Campaign spend: `sync_logs.sync_type='reporting_meta_spend_repair'`, incident key `meta-reporting-campaign-backfill-2026-12-12` — 141 completed audit batches, 6,170 previous rows or absence markers and proposals.

A reversal must be client/key scoped and compare current values with the recorded proposal before restoring only changed fields. If a later legitimate sync has changed them, pause rather than overwrite it. A previously absent campaign row may be removed only if it still matches that repair's proposal and remains attributable to that audit. No rollback or deletion was executed.

## Tests, running reports and deployment

- 112 reporting regression tests passed in ten files. Tests include mapped-account isolation, token failure handling, bounded retry/cooldown, expiry warnings, campaign/account agreement, duplicate rejection, short server pages, date boundaries, attendance, excluded clients and reporting math.
- Deno checks passed for `meta-reporting-health`, `meta-reporting-backfill`, `sync-meta-ad-spend` and `audit-client-accuracy`.
- All four were deployed with source receipts. Invalid caller tests returned 401 before source reads/writes; IWP and AMT dry runs succeeded before backfill execution. Completed repairs were independently read back from the database after the background job ended.
- On December 12, fifteen public yearly reports were browser-checked: all six displayed totals matched the actual mapped-sheet response, daily series summed to its totals, and historical chart sections were present. This is rendering/arithmetic evidence, not certification of upstream records or every chart point.
- PAVE and Clear Summit public reports require their existing passwords. Private reporting/Data Health requires the existing dashboard login; no matching operator session was available. No password guesses, test memberships or access bypasses were used.
- No frontend publication, campaign action, outreach, token change, schema/ACL change or unrelated feature was performed. The new Data Health presentation is preview-only until publication.

## Still required before full certification

1. InjuryPro's account owner must grant reporting access to the denied mapped account. Reauthorization alone cannot substitute for ownership/asset permissions.
2. Independently resolve the remaining sheet-versus-Meta/CRM differences and missing capital/date evidence. No broad zeroing, source-record rewrites or inferred funding reversals are authorized by this report.
3. Verify HPA's inaccessible older source history and the later daily reporting period after December 11.
4. Verify private reports and the PAVE/Clear Summit public reports while an authorized person is signed in. The fifteen public checks do not cover these protected screens.
5. If a durable system-user credential is chosen, enter it only through the client's existing **Meta System User Token** secure form, assigned to that client's required accounts with reporting permission. No new credential was required for the sixteen already working client paths, and none was collected in chat.

## Final December 17 source readback

The deployed health reader rechecked January 1–December 11 against live Meta on December 17: 24 of 25 mapped accounts remain accessible, with the same InjuryPro permission blocker. Direct credential expiry metadata was valid where reported; IWP uses the managed connection and its expiry remains unverified.

The following compares positive Meta account-days with stored campaign sums after backfill. Residual differences remain review-only; no absent Meta days were converted to zero. InjuryPro comparisons cover only its three readable accounts, not a complete client total.

| Client | Missing positive account-days | Differing positive account-days | All mapped accounts readable |
|---|---:|---:|---|
| HRT | 0 | 1 | Yes |
| Newgard Development Group | 0 | 1 | Yes |
| HPA - AI Capital Raising | 0 | 1 | Yes |
| Investing With Purpose 2026 Fund | 0 | 0 | Yes |
| Five Winds | 0 | 0 | Yes |
| Legacy Capital | 0 | 1 | Yes |
| Clever Capital Fund 3 | 0 | 0 | Yes |
| PAVE | 0 | 1 | Yes |
| Texas State Oil | 0 | 1 | Yes |
| NRGX | 0 | 1 | Yes |
| AMT Capital Fund 3 | 0 | 0 | Yes |
| Titan Management Group | 0 | 0 | Yes |
| Paradyme | 0 | 1 | Yes |
| InjuryPro Capital | 0 | 160 | No |
| Redeem Investments / Redemption MRE Income Fund, LLC | 0 | 0 | Yes |
| Clear Summit Investments | 0 | 1 | Yes |
| 310 Capital | 0 | 0 | Yes |

Across readable accounts: 0 missing positive account-days and 169 differing positive account-days. These residual counts are not a certification of sheet/CRM values or former-account history.
