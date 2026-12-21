/** A submission as TracePass hands it out, and what the Registry's answer means for it. */

/** One group of passports to register together. */
export interface Submission {
  id: string;
  /** Sent as the Registry's `Idempotency-Key`: a retry never registers twice. */
  idempotencyKey: string;
  /** The exact body for the Registry. */
  registryRequest: {
    productGroup: "BATTERIES";
    productSubGroup: string;
    submissionItems: { uniqueProductIdentifier: string; granularity: "item" }[];
  };
  /** The Registry's task number, once it accepted the submission. */
  taskId?: string;
}

/** What the Registry's Activity Dashboard says about a submission. */
export interface RegistryTask {
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "ERROR";
  outcome?: "SUCCEEDED" | "FAILED";
  items: { upi: string; errorCodes: string[]; registrationId?: string }[];
}

/** The result reported to TracePass. */
export type SubmissionResult =
  | { state: "registered"; passports: { upi: string; registrationId: string }[] }
  | {
      state: "failed";
      passports: { upi: string; errorCodes: string[] }[];
      errorCodes?: string[];
    };

/**
 * What a finished task means. A passport counts as registered only when the whole task
 * succeeded and the Registry gave a registration number for every address that was sent.
 * @param submission what was sent
 * @param task the Registry's answer
 * @returns the result, or null while the Registry is deciding or when its answer does not fit
 */
export function resultOf(submission: Submission, task: RegistryTask): SubmissionResult | null {
  if (task.status === "ERROR") {
    return { state: "failed", passports: [], errorCodes: ["REGISTRY_TASK_ERROR"] };
  }
  if (task.status !== "COMPLETED") return null;
  const sent = new Set(
    submission.registryRequest.submissionItems.map((i) => i.uniqueProductIdentifier),
  );
  const items = task.items.filter((i) => sent.has(i.upi));
  if (task.outcome === "FAILED") {
    return {
      state: "failed",
      passports: items
        .filter((i) => i.errorCodes.length > 0)
        .map(({ upi, errorCodes }) => ({ upi, errorCodes })),
    };
  }
  const registered = items.flatMap(({ upi, registrationId }) =>
    registrationId ? [{ upi, registrationId }] : [],
  );
  const isComplete =
    task.outcome === "SUCCEEDED" && new Set(registered.map((r) => r.upi)).size === sent.size;
  return isComplete ? { state: "registered", passports: registered } : null;
}
