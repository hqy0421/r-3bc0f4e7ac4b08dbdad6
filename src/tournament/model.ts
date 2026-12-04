import type { Briefing } from "./briefings.ts";

export type StageId = string;
export type EntrantId = string;

export interface StageRule {
  id: StageId;
  name: string;
  laps: number;
  advance: number;
  sources: StageId[];
  entrants: EntrantId[];
}

export interface Verification {
  by: string;
  version: number;
  revoked?: { by: string; reason: string; version: number };
}

export interface Observation {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  lap: number;
  ms: number;
  source: string;
  recorder: string;
  /** Latest independent verification; undefined while the reading has no current approval. */
  verifier?: string;
  /** Full approval history. The latest entry holds the current verifier and any revocation. */
  verification?: Verification[];
  role: "primary" | "supplement";
}

export interface Penalty {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  code: "track-limit" | "unsafe-release";
  ms: number;
  official: string;
}

export type Claim =
  | { kind: "lap"; original: string; replacement: string }
  | { kind: "penalty"; penalty: string; evidence: string; requestedMs: number };

export interface Appeal {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  filedBy: string;
  reason: string;
  claim: Claim;
  decision?: { outcome: "accepted" | "denied"; by: string; reason: string; version: number };
}

export interface Row {
  entrant: EntrantId;
  rank: number | null;
  rawMs: number;
  penaltyMs: number;
  totalMs: number;
  bestMs: number | null;
  evidence: string[];
  penalties: { id: string; ms: number }[];
  missing: number[];
}

export interface Publication {
  number: number;
  version: number;
  rows: Row[];
  advance: EntrantId[];
  starters: EntrantId[];
  by: string;
  reason: string;
}

export interface Stage {
  rule: StageRule;
  state: "scheduled" | "running" | "completed";
  starters: EntrantId[];
  startBasis: { stage: StageId; publication: number }[];
  history: Publication[];
}

export interface State {
  schema: 1;
  briefings?: Briefing[];
  version: number;
  entrants: Record<EntrantId, string>;
  stages: Stage[];
  observations: Observation[];
  penalties: Penalty[];
  appeals: Appeal[];
  journal: { version: number; stage: StageId; kind: string; actor: string }[];
}

export class RuleError extends Error {
  status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export function requireRule(condition: unknown, message: string, status = 422): asserts condition {
  if (!condition) throw new RuleError(message, status);
}

export function stageFor(state: State, id: string): Stage {
  const stage = state.stages.find((item) => item.rule.id === id);
  requireRule(stage, "Unknown stage", 404);
  return stage;
}

/** The reading was approved at least once, and the latest approval has been withdrawn. */
export function isRevoked(item: Observation): boolean {
  const latest = item.verification?.at(-1);
  return Boolean(latest?.revoked);
}

/**
 * Snapshots written before verification history existed only stored the current verifier.
 * Preserve those approvals as the first (unversioned) verification entry so the audit
 * chain and revocation rules work against older journals.
 */
export function migrateVerificationHistory(state: State) {
  for (const item of state.observations) {
    if (!item.verification) {
      item.verification = item.verifier ? [{ by: item.verifier, version: 0 }] : [];
    }
  }
}

export function effectiveStarters(state: State, stage: Stage): string[] {
  if (stage.state !== "scheduled") return stage.starters;
  if (!stage.rule.sources.length) return stage.rule.entrants;
  return [...new Set(stage.rule.sources.flatMap((id) => stageFor(state, id).history.at(-1)?.advance ?? []))];
}

