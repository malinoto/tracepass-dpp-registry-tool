/**
 * One round: finish what an earlier round left open, then take the approved passports from
 * TracePass, send them to the Registry and report each result back.
 */
import { CallFailure } from "../domain/failure.js";
import type { RegistryEnvironment } from "../domain/registry-environment.js";
import { resultOf, type RegistryTask, type Submission } from "../domain/submission.js";
import type { SubmissionResult } from "../domain/submission.js";

/** The Registry, as a round needs it. */
export interface Registry {
  submit(submission: Submission): Promise<string>;
  readTask(taskId: string): Promise<RegistryTask>;
}

/** TracePass, as a round needs it. */
export interface PassportSource {
  listOpen(environment: RegistryEnvironment): Promise<Submission[]>;
  takeNext(environment: RegistryEnvironment): Promise<{
    submissions: Submission[];
    leftOut: { id: string; message: string; details?: string[] }[];
    hasMore: boolean;
  }>;
  reportTask(id: string, taskId: string): Promise<void>;
  reportResult(id: string, result: SubmissionResult): Promise<void>;
}

/** What a round needs. */
export interface RoundContext {
  environment: RegistryEnvironment;
  registry: Registry;
  passports: PassportSource;
  /** Writes one line for the person who runs the tool. */
  say: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

/** What a round did, in passports. */
export interface RoundSummary {
  registered: number;
  refused: number;
  leftOut: number;
  /** Still waiting for the Registry; the next round continues. */
  waiting: number;
}

/** The pauses while the Registry decides: about five minutes together. */
const POLL_PAUSES_MS = [2000, 3000, 5000, 10_000, 20_000, ...Array<number>(9).fill(30_000)];

/** A round never takes more than this many times, so a fault cannot keep it going for ever. */
const MOST_TAKES = 1000;

const countOf = (submission: Submission): number =>
  submission.registryRequest.submissionItems.length;

const passportsText = (n: number): string => `${String(n)} passport${n === 1 ? "" : "s"}`;

// Null when the Registry needs longer than this round waits.
async function waitForResult(
  { registry, sleep }: RoundContext,
  submission: Submission,
  taskId: string,
): Promise<SubmissionResult | null> {
  for (const pause of [0, ...POLL_PAUSES_MS]) {
    if (pause > 0) await sleep(pause);
    const task = await registry.readTask(taskId);
    const result = resultOf(submission, task);
    if (result) return result;
    if (task.status === "COMPLETED") {
      throw new CallFailure("undecided", "The Registry's result does not match what was sent.");
    }
  }
  return null;
}

// Sends the submission unless an earlier round did.
async function decide(
  context: RoundContext,
  submission: Submission,
): Promise<SubmissionResult | null> {
  let { taskId } = submission;
  if (!taskId) {
    try {
      taskId = await context.registry.submit(submission);
    } catch (error) {
      if (!(error instanceof CallFailure) || error.kind !== "refused") throw error;
      return { state: "failed", passports: [], errorCodes: [...error.codes] };
    }
    await context.passports.reportTask(submission.id, taskId);
  }
  return waitForResult(context, submission, taskId);
}

async function finish(
  context: RoundContext,
  submission: Submission,
  summary: RoundSummary,
): Promise<void> {
  const { passports, say } = context;
  const count = countOf(submission);
  let result: SubmissionResult | null;
  try {
    result = await decide(context, submission);
    if (result) await passports.reportResult(submission.id, result);
  } catch (error) {
    // Only this submission is unclear; the others can still go. Anything else stops the round.
    if (!(error instanceof CallFailure) || error.kind !== "undecided") throw error;
    say(`${passportsText(count)}: ${error.message} The next run tries again.`);
    summary.waiting += count;
    return;
  }
  if (!result) {
    say(`${passportsText(count)}: the Registry is still deciding. The next run continues.`);
    summary.waiting += count;
  } else if (result.state === "registered") {
    summary.registered += count;
    for (const p of result.passports) say(`Registered: ${p.upi} (${p.registrationId})`);
  } else {
    summary.refused += count;
    const codes = result.errorCodes?.join(", ") ?? "";
    say(`Not registered: ${passportsText(count)}${codes ? ` (${codes})` : ""}. See TracePass.`);
    for (const p of result.passports) say(`  Refused: ${p.upi} (${p.errorCodes.join(", ")})`);
  }
}

/**
 * Run one round.
 * @param context what it needs
 * @returns what it did
 * @throws {CallFailure} when a service does not answer or does not let the tool in; what was
 *   started stays open and the next round continues it
 */
export async function runRound(context: RoundContext): Promise<RoundSummary> {
  const { environment, passports, say } = context;
  const summary: RoundSummary = { registered: 0, refused: 0, leftOut: 0, waiting: 0 };
  for (const submission of await passports.listOpen(environment)) {
    say(`Continuing an earlier submission of ${passportsText(countOf(submission))}.`);
    await finish(context, submission, summary);
  }
  for (let take = 0; take < MOST_TAKES; take++) {
    const next = await passports.takeNext(environment);
    summary.leftOut += next.leftOut.length;
    for (const p of next.leftOut) {
      say(`Left out: passport ${p.id}. ${p.message}`);
      for (const detail of p.details ?? []) say(`  ${detail}`);
    }
    for (const submission of next.submissions) await finish(context, submission, summary);
    const didNothing = next.submissions.length + next.leftOut.length === 0;
    if (!next.hasMore || didNothing) break;
  }
  return summary;
}
