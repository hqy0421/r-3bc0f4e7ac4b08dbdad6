import { isRevoked, requireRule } from "../tournament/model.ts";
import type { Appeal, Observation, Publication, State, Stage } from "../tournament/model.ts";

export type AppealReference = {
  appealId: string;
  stage: string;
  entrant: string;
  use: "original" | "replacement" | "penalty evidence";
  outcome: string;
  decidedVersion?: number;
};

export type EditionReference = {
  stage: string;
  edition: number;
  version: number;
  entrant: string;
};

export type RecheckImpact = {
  observation: Observation;
  open: boolean;
  appeals: AppealReference[];
  editions: EditionReference[];
};

/** Every observation id an appeal claim relies on. */
export function citedEvidenceIds(appeal: Appeal): string[] {
  const claim = appeal.claim;
  return claim.kind === "lap" ? [claim.original, claim.replacement] : [claim.evidence];
}

function appealUse(appeal: Appeal, id: string): AppealReference["use"] | null {
  const claim = appeal.claim;
  if (claim.kind === "lap") {
    if (claim.replacement === id) return "replacement";
    if (claim.original === id) return "original";
    return null;
  }
  return claim.evidence === id ? "penalty evidence" : null;
}

export function appealReliesOnRevoked(state: State, appeal: Appeal): boolean {
  const records = new Map(state.observations.map((item) => [item.id, item]));
  return citedEvidenceIds(appeal).some((id) => {
    const item = records.get(id);
    return item ? isRevoked(item) : false;
  });
}

export function openRevocations(state: State, stageId?: string): Observation[] {
  return state.observations.filter((item) =>
    (!stageId || item.stage === stageId) && isRevoked(item));
}

/** Trace every case (appeal) and every official edition that carries one reading. */
export function recheckImpact(state: State, id: string): RecheckImpact {
  const observation = state.observations.find((item) => item.id === id);
  requireRule(observation, "Unknown observation", 404);
  const appeals: AppealReference[] = [];
  for (const appeal of state.appeals) {
    const use = appealUse(appeal, id);
    if (use) {
      appeals.push({
        appealId: appeal.id, stage: appeal.stage, entrant: appeal.entrant, use,
        outcome: appeal.decision?.outcome ?? "pending", decidedVersion: appeal.decision?.version,
      });
    }
  }
  const editions: EditionReference[] = [];
  for (const stage of state.stages) {
    for (const publication of stage.history) {
      for (const row of publication.rows) {
        if (row.evidence.includes(id)) {
          editions.push({ stage: stage.rule.id, edition: publication.number,
            version: publication.version, entrant: row.entrant });
        }
      }
    }
  }
  return { observation, open: isRevoked(observation), appeals, editions };
}

/** Open revocations that must be resolved before a new edition of this stage can be published. */
export function publicationBlocks(state: State, stage: Stage): RecheckImpact[] {
  return openRevocations(state, stage.rule.id).map((item) => recheckImpact(state, item.id));
}

/** Unresolved re-reviews carried by a frozen official edition, for the "review incomplete" notice. */
export function editionRecheckNotices(state: State, stage: Stage, publication: Publication) {
  const used = new Set(publication.rows.flatMap((row) => row.evidence));
  return openRevocations(state, stage.rule.id)
    .filter((item) => used.has(item.id))
    .map((item) => recheckImpact(state, item.id));
}
