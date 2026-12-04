import type { Publication, Stage, State } from "../tournament/model.ts";
import { isRevoked } from "../tournament/model.ts";

type Finding = {
  stage?: string;
  key: string;
  severity: "error" | "note";
  message: string;
  references: string[];
};

export function integrityReport(state: State, stage?: Stage) {
  const issues: Finding[] = [];
  const stages = stage ? [stage] : state.stages;
  const observed = new Map(state.observations.map((row) => [row.id, row]));
  const allStages = new Map(state.stages.map((item) => [item.rule.id, item]));
  const add = (key: string, message: string, references: string[], id?: string, severity: Finding["severity"] = "error") => {
    issues.push({ stage: id, key, message, references, severity });
  };
  for (const event of state.journal) {
    if (event.version < 1 || event.version > state.version || !allStages.has(event.stage)) {
      if (!stage || event.stage === stage.rule.id) {
        add("command", "Command refers to an unavailable stage or version", [String(event.version)], event.stage);
      }
    }
  }
  const totals = { stages: stages.length, publications: 0, evidence: 0, errors: 0 };
  for (const item of stages) {
    const id = item.rule.id;
    const complete = state.observations.filter((row) => row.stage === id);
    totals.evidence += complete.length;
    totals.publications += item.history.length;
    const actual = new Set(item.starters);
    if (actual.size !== item.starters.length) add("duplicate-starter", "Recorded starters repeat", item.starters, id);
    for (const person of actual) {
      if (!Object.hasOwn(state.entrants, person)) add("entrant-missing", "Recorded starter is not on the roster", [person], id);
    }
    for (const initial of item.startBasis) {
      const previous = allStages.get(initial.stage)?.history.find((entry) => entry.number === initial.publication);
      if (!previous || !item.rule.sources.includes(initial.stage)) {
        add("grid-source", "A recorded starter source is unavailable",
          [initial.stage, String(initial.publication)], id);
      }
    }
    item.history.forEach((edition, index) => {
      if (edition.number !== index + 1) add("edition-sequence", "Official editions are out of order", [String(edition.number)], id);
      for (const row of edition.rows) {
        if (!edition.starters.includes(row.entrant)) {
          add("unlisted-result", "Official result has no matching starter", [String(edition.number), row.entrant], id);
        }
        editionEvidence(edition, row.entrant, row.evidence, id);
      }
    });
    for (const row of complete) {
      if (row.verifier && row.verifier.toLowerCase() === row.recorder.toLowerCase()) {
        add("verification", "Recorder and verifier coincide", [row.id], id);
      }
      if (!actual.has(row.entrant)) add("observation-grid", "Recorded reading has no starter", [row.id], id);
      const history = row.verification ?? [];
      if (history.length) {
        const latest = history.at(-1)!;
        if (latest.revoked && row.verifier) add("revocation-state", "Revoked reading still carries a current verifier", [row.id], id);
        if (!latest.revoked && !row.verifier) add("verification", "Approved reading has no current verifier", [row.id], id);
        for (const entry of history) {
          if (entry.by.toLowerCase() === row.recorder.toLowerCase()) {
            add("verification", "Recorder and verifier coincide", [row.id], id);
          }
          if (entry.revoked && entry.revoked.by.toLowerCase() !== entry.by.toLowerCase()) {
            add("revocation-chain", "A verification was withdrawn by someone other than its verifier", [row.id], id);
          }
        }
      } else if (row.verifier) {
        add("verification", "Current verifier is missing from the approval audit chain", [row.id], id);
      }
      if (isRevoked(row)) {
        add("recheck-open", "Supplemental evidence approval is withdrawn and re-review is open",
          [row.id], id, "note");
      }
    }
    if (!item.history.length && item.state === "running") {
      add("unpublished", "Running stage has no official result yet", [], id, "note");
    }
  }
  issues.sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error")
    || (a.stage ?? "").localeCompare(b.stage ?? "") || a.key.localeCompare(b.key));
  totals.errors = issues.filter((issue) => issue.severity === "error").length;
  return { version: state.version, stage: stage?.rule.id, totals, issues };

  function editionEvidence(edition: Publication, driver: string, references: string[], id: string) {
    for (const key of references) {
      const record = observed.get(key);
      const identifiers = [String(edition.number), driver, key];
      if (!record) {
        add("reading-missing", "Official edition refers to a missing observation", identifiers, id);
      } else if (record.stage !== id || record.entrant !== driver) {
        add("invalid-reading", "Official edition uses a reading from the wrong stage or driver", identifiers, id);
      } else if (!record.verifier && !isRevoked(record)) {
        add("invalid-reading", "Official edition uses an unverified reading", identifiers, id);
      }
      // A revoked reading kept inside a frozen historical edition is expected: the
      // edition was signed while the approval stood. The recheck-open note flags it.
    }
  }
}
