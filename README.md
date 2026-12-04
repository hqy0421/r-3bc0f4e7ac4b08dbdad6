# ScoreAppeal

ScoreAppeal is a local race-control workbench for a synthetic circuit meet. It uses TypeScript on Node.js 22.18+ (native type stripping), browser JavaScript and no external dependencies.

```sh
npm run check:syntax
npm test
npm start
```

Open http://127.0.0.1:4100 in a current browser. The server binds to loopback. The workbench uses operator labels for simulated separation of duties. Set `PORT` to choose another port and `SCOREAPPEAL_DB` to choose a snapshot file. The default is `var/meet.json`. Point the server at a new path to open an independent copy of the synthetic meet. Run one server per snapshot path.

## Race control walkthrough

1. In East Pier Heat, record lap 1 for K02 with source Loop 1 and recorder Timing C. Verify the new record as Timing D. The live table shows only lap 2 missing. A reading entered by the same verifier as recorder is not accepted.
2. In Breakwater Semi-final, try a 9-second unsafe release penalty for B07. The trial qualifiers become A12 and C21. The official qualifiers remain B07 and A12.
3. In Breakwater Semi-final, note C21's track-limit penalty ID. Record a supplemental lap 2 reading for C21 (50200 ms, source Review camera) and verify it with a different operator label. File a penalty appeal referencing that penalty and the new evidence, requesting 0 ms. Accept as a separate adjudicator. The live qualifiers become C21 and B07. Publish to update Beacon Final's eligibility. The first result stays in publication history.
4. In Harbor Heat, note D05's official lap 1 evidence ID. Add and independently verify a 49000 ms supplemental lap 1 reading for D05. File a lap appeal referencing those two IDs, accept it, and publish. The Semi-final shows D05 as newly eligible and C21 as a recorded starter no longer eligible. Its actual starters and published results remain reviewable. The Final continues to source its field from the Semi-final's current official publication.

## Operations views

- **Reports and evidence** shows live and official lap splits, source pathways, appeal and penalty provenance, changes between editions and an operator-filtered chronology. Export a displayed table as CSV.
- **Steward desk** records and retires stage briefings, lists work still outstanding, compares published and live readiness, and inspects references in the local ledger. Look up a driver or print an exact official edition.
- **Penalty scenarios** compares independent penalty changes against the same live state. Running a scenario changes no timing, penalties or published results.
- **Timing sheet** checks pasted CSV with header entrant,lap,ms,source,role. Rows that pass can be recorded together against the checked meet version, then verified independently in Race control.
- **Official results** follows protected published editions, with a linkable stage and edition selector and a gap view. Select an earlier edition to inspect its original results.

## Rules and local HTTP

Verified primary lap readings determine raw time. A verified supplemental reading affects scoring only through an accepted decision. Finished entrants sort by raw time plus penalties, then fastest lap, then entrant ID. Missing laps bar publication. Track limits add 4000 ms and unsafe release adds 9000 ms. Pending or denied decisions have no score effect. Accepted decisions change the live projection; downstream eligibility only follows publications. Once started, a stage's actual grid and source edition references are frozen.

### Withdrawing a supplemental verification

A verifier can withdraw an approval they themselves granted, using the `revoke` command with a reason. Only supplemental evidence is withdrawable, only the operator who granted the current approval may withdraw it, and a reason is required. The original verification and the withdrawal both stay on the reading's audit chain (`verification`), so either is queryable afterwards. A withdrawn reading loses its effective status immediately; an independently re-verified reading closes the re-review and can be withdrawn again by the new verifier.

A withdrawal cascades through everything that referenced the reading:

- An accepted appeal that cited it stops scoring in the live projection (the prior primary reading or penalty resumes) and reopens on the docket as `recheck`. A pending appeal cannot be decided — accepted or denied — while its evidence is withdrawn, and a fresh appeal cannot cite withdrawn evidence. These checks run at command time, so an adjudicator who opened the case before the withdrawal still cannot turn the dead evidence into an accepted decision after reloading.
- A recheck impact report (`GET /api/operations/recheck?id=…`) traces every appeal case and every official edition across the meet that carries the reading, since one reading can back several cases and several results.
- Frozen official editions never change and stay open for inspection, but any edition carrying a withdrawn reading is flagged "re-review incomplete". A new edition cannot be published while any withdrawal on that stage is open, so the reading cannot be signed back into results until disposition (re-verification, or replacement evidence in a new case) closes it.
- The evidence trail, chronology, integrity ledger and stage readiness views all surface the open re-review; the integrity ledger treats revoked readings inside historical editions as expected history rather than corruption.

- `GET /api/meet` returns the latest version, timing evidence, live projection, docket, official results and historical editions.
- `GET /api/trial?stage=semi&entrant=B07&code=unsafe-release` returns a read-only trial with its originating stage and version.
- `POST /api/commands` accepts a JSON object with `kind`, `stage`, `actor`, `baseVersion` and action fields. Commands are `start`, `observe`, `verify`, `revoke`, `penalize`, `appeal`, `decide` and `publish`. HTTP 409 asks the caller to reload before retrying. The workbench forms use the same endpoint.

