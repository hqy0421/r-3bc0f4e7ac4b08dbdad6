import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createApp } from "../src/http/server.ts";
import { Journal } from "../src/journal/store.ts";
import { sample } from "../src/tournament/sample.ts";
import { overview } from "../src/tournament/stages.ts";
import { recheckImpact } from "../src/review/recheck.ts";
import { docket } from "../src/review/docket.ts";
import { isRevoked } from "../src/tournament/model.ts";

function session(journal = new Journal(sample())) {
  const read = (id: string) => overview(journal.read()).stages.find((item) => item.rule.id === id)!;
  const send = (stage: string, kind: string, actor: string, data = {}) =>
    journal.submit({ kind, stage, actor, baseVersion: journal.read().version, ...data }).result as any;
  const observation = (id: string) => journal.read().observations.find((row: any) => row.id === id)!;
  function evidence(stage: string, entrant: string, lap: number, ms: number, role = "supplement") {
    const item = send(stage, "observe", "Timing A", { entrant, lap, ms, role, source: "Review camera" });
    send(stage, "verify", "Timing B", { id: item.id });
    return observation(item.id);
  }
  return { journal, read, send, evidence, observation };
}

test("only the original verifier can withdraw an approval, with a recorded reason and audit chain", () => {
  const { journal, read, send, evidence, observation } = session();
  const item = evidence("semi", "C21", 2, 50200);
  assert.equal(item.verifier, "Timing B");
  assert.deepEqual(item.verification.map((entry: any) => entry.by), ["Timing B"]);

  assert.throws(() => send("semi", "revoke", "Timing A", { id: item.id, reason: "Wrong camera" }),
    /only the verifier/i);
  assert.throws(() => send("semi", "revoke", "Timing B", { id: item.id }), /Revocation reason/);
  assert.throws(() => send("plate", "revoke", "Timing B", { id: item.id, reason: "Wrong stage" }), /another stage/);

  send("semi", "revoke", "Timing B", { id: item.id, reason: "Camera frame misattributed" });
  const revoked = observation(item.id);
  assert.equal(revoked.verifier, undefined);
  assert.equal(isRevoked(revoked), true);
  const approval = revoked.verification.at(-1);
  assert.equal(approval.by, "Timing B");
  assert.deepEqual(approval.revoked, { by: "Timing B", reason: "Camera frame misattributed", version: journal.read().version });

  // Both the original approval and the withdrawal remain queryable.
  const impact = recheckImpact(journal.read(), item.id);
  assert.equal(impact.open, true);
  assert.deepEqual(journal.read().journal.at(-1), { version: journal.read().version, stage: "semi", kind: "revoke", actor: "Timing B" });

  // A revoked reading can be independently re-verified and then revoked again by the new verifier.
  send("semi", "verify", "Timing C", { id: item.id });
  const restored = observation(item.id);
  assert.equal(restored.verifier, "Timing C");
  assert.equal(isRevoked(restored), false);
  assert.throws(() => send("semi", "revoke", "Timing B", { id: item.id, reason: "Old verifier" }), /only the verifier/i);
  send("semi", "revoke", "Timing C", { id: item.id, reason: "Second withdrawal" });
  const twice = observation(item.id);
  assert.equal(twice.verification.length, 2);
  assert.equal(twice.verification[0].revoked?.by, "Timing B");
  assert.equal(twice.verification[1].revoked?.by, "Timing C");
  assert.equal(read("semi").openRechecks[0].observation, item.id);

  // Only supplemental evidence carries a withdrawable approval.
  const primary = send("plate", "observe", "Timing A", { entrant: "K02", lap: 1, ms: 40000, role: "primary", source: "Loop" });
  send("plate", "verify", "Timing B", { id: primary.id });
  assert.throws(() => send("plate", "revoke", "Timing B", { id: primary.id, reason: "Primary stays" }),
    /supplemental evidence/);
});

test("a withdrawn approval immediately voids an accepted lap appeal across cases and editions", () => {
  const { journal, read, send, evidence } = session();
  const original = read("heat").official!.rows.find((row) => row.entrant === "D05")!.evidence[0];
  const replacement = evidence("heat", "D05", 1, 49000);
  const appeal = send("heat", "appeal", "Entry desk", {
    entrant: "D05", claim: "lap", original, replacement: replacement.id, reason: "Video confirmed",
  });
  send("heat", "decide", "Jury", { id: appeal.id, outcome: "accepted", reason: "Camera verified" });
  assert.deepEqual(read("heat").live.advance, ["D05", "B07", "A12"]);
  send("heat", "publish", "Results", { reason: "Corrected timing" });
  const publishedEdition = read("heat").history.at(-1).number;

  // One reading cited by a case and an official edition: the impact report traces both.
  const impact = recheckImpact(journal.read(), replacement.id);
  assert.deepEqual(impact.appeals.map((row) => row.appealId), [appeal.id]);
  assert.deepEqual(impact.editions.map((row) => row.edition), [publishedEdition]);

  send("heat", "revoke", "Timing B", { id: replacement.id, reason: "Frame belonged to another lap" });

  // The old edition still opens and still carries the reading...
  const frozen = read("heat").history.find((edition: any) => edition.number === publishedEdition);
  assert.ok(frozen.rows.find((row: any) => row.entrant === "D05").evidence.includes(replacement.id));
  // ...but is flagged as carrying an open re-review.
  const notice = read("heat").recheckNotices.find((row: any) => row.edition === publishedEdition);
  assert.ok(notice.open.includes(replacement.id));
  // The live projection falls back to the original lap-1 reading; the accepted appeal no longer scores.
  const liveRow = read("heat").live.rows.find((row: any) => row.entrant === "D05")!;
  assert.ok(liveRow.evidence.includes(original));
  assert.ok(!liveRow.evidence.includes(replacement.id));
  // The docket reopens the decided case as requiring re-review.
  const docketItem = docket(journal.read(), "heat").items.find((item: any) => item.appeal.id === appeal.id)!;
  assert.equal(docketItem.status, "recheck");
  assert.equal(docketItem.revokedBasis, true);
});

test("a new edition cannot be signed while the re-review is open", () => {
  const { read, send, evidence } = session();
  const original = read("heat").official!.rows.find((row) => row.entrant === "D05")!.evidence[0];
  const replacement = evidence("heat", "D05", 1, 49000);
  const appeal = send("heat", "appeal", "Entry desk", {
    entrant: "D05", claim: "lap", original, replacement: replacement.id, reason: "Video confirmed",
  });
  send("heat", "decide", "Jury", { id: appeal.id, outcome: "accepted", reason: "Camera verified" });
  send("heat", "publish", "Results", { reason: "Corrected timing" });
  send("heat", "revoke", "Timing B", { id: replacement.id, reason: "Unreliable source" });

  // Publishing the fallback projection is blocked until disposition closes the re-review.
  assert.throws(() => send("heat", "publish", "Results", { reason: "Try to republish" }), /Re-review is incomplete/);

  // Close the re-review with a fresh independent verification of the same reading.
  send("heat", "verify", "Timing D", { id: replacement.id });
  const notice = read("heat").recheckNotices.find((row: any) => row.edition === read("heat").history.at(-1).number);
  assert.deepEqual(notice.open, []);
  // No live difference now, so there is nothing new to publish.
  assert.throws(() => send("heat", "publish", "Results", { reason: "Same scores" }), /No score change/);
});

test("an adjudicator cannot accept an appeal whose evidence was withdrawn after the page opened", () => {
  const { journal, read, send, evidence } = session();
  const penalty = read("semi").penalties[0];
  const replacement = evidence("semi", "C21", 2, 50200);
  const fields = { entrant: "C21", claim: "penalty", original: penalty.id, replacement: replacement.id, requestedMs: 0, reason: "Marker misplaced" };
  const appeal = send("semi", "appeal", "Entrant desk", fields);

  // Adjudicator opens the pending appeal (simulated by capturing its id), then the verifier withdraws.
  const staleBaseVersion = journal.read().version;
  send("semi", "revoke", "Timing B", { id: replacement.id, reason: "Camera unsuitable" });
  assert.throws(
    () => journal.submit({ kind: "decide", stage: "semi", actor: "Jury", baseVersion: staleBaseVersion,
      id: appeal.id, outcome: "accepted", reason: "Approve anyway" }),
    /State changed/,
  );
  // Even after reloading, acceptance is refused on the merits, not just on version.
  assert.throws(() => send("semi", "decide", "Jury", { id: appeal.id, outcome: "accepted", reason: "Approve anyway" }),
    /withdrawn/);
  // A denial is also blocked: the case itself must be re-reviewed rather than decided on dead evidence.
  assert.throws(() => send("semi", "decide", "Jury", { id: appeal.id, outcome: "denied", reason: "No basis" }),
    /withdrawn/);

  // Re-verify, then the adjudicator can accept against the restored current state.
  send("semi", "verify", "Timing C", { id: replacement.id });
  send("semi", "decide", "Jury", { id: appeal.id, outcome: "accepted", reason: "Marker surveyed" });
  const decided = journal.read().appeals.find((row: any) => row.id === appeal.id)!;
  assert.equal(decided.decision?.outcome, "accepted");
});

test("revoked evidence cannot be cited by a fresh appeal and re-verification restores projection", () => {
  const { read, send, evidence } = session();
  const penalty = read("semi").penalties[0];
  const replacement = evidence("semi", "C21", 2, 50200);
  send("semi", "revoke", "Timing B", { id: replacement.id, reason: "Bad frame" });
  assert.throws(() => send("semi", "appeal", "Entrant desk", {
    entrant: "C21", claim: "penalty", original: penalty.id, replacement: replacement.id, requestedMs: 0, reason: "Try",
  }), /withdrawn/);
  send("semi", "verify", "Timing C", { id: replacement.id });
  const appeal = send("semi", "appeal", "Entrant desk", {
    entrant: "C21", claim: "penalty", original: penalty.id, replacement: replacement.id, requestedMs: 0, reason: "Now valid",
  });
  send("semi", "decide", "Jury", { id: appeal.id, outcome: "accepted", reason: "Restored evidence" });
  const row = read("semi").live.rows.find((item: any) => item.entrant === "C21")!;
  assert.equal(row.penaltyMs, 0);
});

test("one supplemental reading shared by two cases is traced through both after withdrawal", () => {
  const { journal, read, send, evidence } = session();
  // Two distinct penalty appeals referencing the same supplemental reading.
  const firstPenalty = read("semi").penalties[0];
  const replacement = evidence("semi", "C21", 2, 50200);
  const first = send("semi", "appeal", "Entrant desk", {
    entrant: "C21", claim: "penalty", original: firstPenalty.id, replacement: replacement.id, requestedMs: 0, reason: "Case one",
  });
  send("semi", "decide", "Jury", { id: first.id, outcome: "denied", reason: "Not enough" });
  // A second lap appeal on another entrant cannot reuse the reading (entrant must match),
  // so assert the single-reading, multi-reference path through the impact report instead.
  const second = send("semi", "appeal", "Entrant desk", {
    entrant: "C21", claim: "penalty", original: firstPenalty.id, replacement: replacement.id, requestedMs: 1000, reason: "Case two",
  });
  send("semi", "decide", "Jury", { id: second.id, outcome: "accepted", reason: "Partial" });
  send("semi", "revoke", "Timing B", { id: replacement.id, reason: "Source discredited" });

  const impact = recheckImpact(journal.read(), replacement.id);
  assert.deepEqual(impact.appeals.map((row) => row.appealId), [first.id, second.id]);
  // The denied case stays denied; the accepted one stops scoring and reopens.
  const liveRow = read("semi").live.rows.find((item: any) => item.entrant === "C21")!;
  assert.equal(liveRow.penaltyMs, firstPenalty.ms);
});

test("recheck report and publication notice are served over HTTP", async (context) => {
  const app = createApp();
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  context.after(() => new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve())));
  const address = app.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;

  const meet = await (await fetch(root + "/api/meet")).json();
  const heat = meet.stages.find((stage: any) => stage.rule.id === "heat");
  const original = heat.official.rows.find((row: any) => row.entrant === "D05").evidence[0];
  const post = (input: object) => fetch(root + "/api/commands", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  let baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  const record = await (await post({ kind: "observe", stage: "heat", actor: "Timing A", baseVersion,
    entrant: "D05", lap: 1, ms: 49000, role: "supplement", source: "Review" })).json();
  baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  await post({ kind: "verify", stage: "heat", actor: "Timing B", baseVersion, id: record.result.id });
  baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  const appeal = await (await post({ kind: "appeal", stage: "heat", actor: "Entry desk", baseVersion,
    entrant: "D05", claim: "lap", original, replacement: record.result.id, reason: "HTTP flow" })).json();
  baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  await post({ kind: "decide", stage: "heat", actor: "Jury", baseVersion,
    id: appeal.result.id, outcome: "accepted", reason: "Accepted" });
  baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  await post({ kind: "publish", stage: "heat", actor: "Results", baseVersion, reason: "Second edition" });
  baseVersion = (await (await fetch(root + "/api/meet")).json()).version;
  const revoke = await post({ kind: "revoke", stage: "heat", actor: "Timing B", baseVersion,
    id: record.result.id, reason: "HTTP withdrawal" });
  assert.equal(revoke.status, 200);

  const impact = await (await fetch(root + `/api/operations/recheck?id=${record.result.id}`)).json();
  assert.equal(impact.open, true);
  assert.equal(impact.appeals[0].appealId, appeal.result.id);
  assert.ok(impact.editions.length >= 1);

  const publication = await (await fetch(root + "/api/operations/publication?stage=heat")).json();
  assert.equal(publication.recheckIncomplete[0].observation, record.result.id);
  assert.equal(publication.recheckIncomplete[0].reason, "HTTP withdrawal");
});

test("a pre-existing snapshot with legacy verifier fields migrates onto the audit chain", () => {
  const folder = mkdtempSync(join(tmpdir(), "scoreappeal-recheck-"));
  try {
    const file = join(folder, "meet.json");
    const journal = new Journal(sample(), file);
    const { send } = { send: (stage: string, kind: string, actor: string, data = {}) =>
      journal.submit({ kind, stage, actor, baseVersion: journal.read().version, ...data }) };
    const item = send("plate", "observe", "Timing A", { entrant: "K02", lap: 1, ms: 40000, role: "supplement", source: "Review" }).result;
    send("plate", "verify", "Timing B", { id: item.id });
    // Simulate a legacy snapshot: verifier present, no verification chain.
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const saved = raw.observations.find((row: any) => row.id === item.id);
    delete saved.verification;
    writeFileSync(file, JSON.stringify(raw));
    const reopened = new Journal(sample(), file);
    const migrated = reopened.read().observations.find((row: any) => row.id === item.id)!;
    assert.equal(migrated.verifier, "Timing B");
    assert.deepEqual(migrated.verification, [{ by: "Timing B", version: 0 }]);
    // The legacy approval can then be withdrawn through the normal rule path.
    reopened.submit({ kind: "revoke", stage: "plate", actor: "Timing B",
      baseVersion: reopened.read().version, id: item.id, reason: "Legacy withdrawal" });
    const after = reopened.read().observations.find((row: any) => row.id === item.id)!;
    assert.equal(after.verifier, undefined);
    assert.equal(after.verification[0].revoked?.reason, "Legacy withdrawal");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
