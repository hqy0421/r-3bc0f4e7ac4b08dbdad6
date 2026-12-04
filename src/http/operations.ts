import type { State } from "../tournament/model.ts";
import { requireRule, stageFor } from "../tournament/model.ts";
import { briefingStates, facilities, stageBriefings } from "../tournament/briefings.ts";
import { competitorDirectory, competitorRecord } from "../tournament/competitors.ts";
import { reviewWorkload } from "../review/workload.ts";
import { stageReadiness } from "../tournament/readiness.ts";
import { stageCoverage } from "../evidence/coverage.ts";
import { integrityReport } from "../journal/integrity.ts";
import { publicationFor, qualifyingReport } from "../tournament/qualifying.ts";
import { editionRecheckNotices, recheckImpact } from "../review/recheck.ts";

function values(input: URLSearchParams, allowed: readonly string[]) {
  const pairs = new Map();
  for (const [key, value] of input) {
    requireRule(value.trim() && value.length <= 200 && allowed.includes(key) && !pairs.has(key),
      `Invalid or repeated query field ${key}`, 400);
    pairs.set(key, value.trim());
  }
  return (name: string): string | undefined => pairs.get(name);
}

function numeric(input: string | undefined, field: string, max = Number.MAX_SAFE_INTEGER) {
  if (input === undefined) return undefined;
  const value = Number(input);
  requireRule(/^\d+$/.test(input) && Number.isSafeInteger(value) && value >= 1 && value <= max,
    `Invalid ${field}`, 400);
  return value;
}

const routes = new Map<string, (state: State, input: URLSearchParams) => unknown>([
  ["/api/operations/briefings", (state, input) => {
    const args = values(input, ["stage", "facility", "status", "before", "limit"]);
    const stage = stageFor(state, args("stage") ?? "");
    const desk = facilities.find((id) => id === args("facility"));
    const status = briefingStates.find((id) => id === args("status"));
    requireRule(desk || !args("facility"), "Unknown desk", 400);
    requireRule(status || !args("status"), "Unknown briefing status", 400);
    return stageBriefings(state, stage, {
      facility: desk, status, before: numeric(args("before"), "before"),
      limit: numeric(args("limit"), "limit", 100),
    });
  }],
  ["/api/operations/workload", (state, input) => reviewWorkload(state, values(input, ["stage"])("stage"))],
  ["/api/operations/readiness", (state, input) => stageReadiness(state, values(input, ["stage"])("stage") ?? "")],
  ["/api/operations/coverage", (state, input) => stageCoverage(state, values(input, ["stage"])("stage") ?? "")],
  ["/api/operations/audit", (state, input) => {
    const id = values(input, ["stage"])("stage");
    return integrityReport(state, id ? stageFor(state, id) : undefined);
  }],
  ["/api/operations/directory", (state, input) => competitorDirectory(state, values(input, ["search"])("search"))],
  ["/api/operations/competitor", (state, input) => competitorRecord(state, values(input, ["driver"])("driver") ?? "")],
  ["/api/operations/publication", (state, input) => {
    const args = values(input, ["stage", "edition"]);
    const stage = stageFor(state, args("stage") ?? "");
    const number = numeric(args("edition"), "edition") ?? stage.history.at(-1)?.number;
    requireRule(number !== undefined, "This stage has no official edition", 404);
    const edition = publicationFor(state, { stage: stage.rule.id, edition: number });
    const rechecks = editionRecheckNotices(state, stage, edition);
    return {
      version: state.version, stage: stage.rule.id, name: stage.rule.name,
      edition,
      recheckIncomplete: rechecks.map((block) => ({
        observation: block.observation.id,
        revokedBy: block.observation.verification?.at(-1)?.revoked?.by,
        reason: block.observation.verification?.at(-1)?.revoked?.reason,
        appeals: block.appeals.map((reference) => reference.appealId),
      })),
      sources: qualifyingReport(state, stage.rule.id).sources.map((row) => ({
        name: row.name, stage: row.stage, whenStarted: row.editionAtStart,
      })),
    };
  }],
  ["/api/operations/recheck", (state, input) => {
    const id = values(input, ["id"])("id") ?? "";
    return recheckImpact(state, id);
  }],
]);

export function serveOperation(state: State, path: URL) {
  return routes.get(path.pathname)?.(state, path.searchParams);
}

export function operationAvailable(pathname: string) {
  return routes.has(pathname);
}
