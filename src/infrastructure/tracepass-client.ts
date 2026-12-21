/** Talks to TracePass: takes the approved passports and reports the results. */
import { z } from "zod";
import { CallFailure } from "../domain/failure.js";
import type { RegistryEnvironment } from "../domain/registry-environment.js";
import type { Submission, SubmissionResult } from "../domain/submission.js";
import { parseJson, sendWithRetry, type HttpResponse, type Sleep, type Transport } from "./http.js";

/** The TracePass API. Fixed in the code, like the Registry's addresses. */
export const TRACEPASS_URL = "https://app.tracepass.eu";

const submission = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  idempotencyKey: z.string().min(1).max(128),
  registryRequest: z.object({
    productGroup: z.literal("BATTERIES"),
    productSubGroup: z.string().min(1),
    submissionItems: z
      .array(
        z.object({
          uniqueProductIdentifier: z.url({ protocol: /^https?$/ }),
          granularity: z.literal("item"),
        }),
      )
      .min(1)
      .max(100),
  }),
  taskId: z.string().min(1).optional(),
});

const openAnswer = z.object({ submissions: z.array(submission) });

const roundAnswer = z.object({
  submissions: z.array(submission),
  leftOut: z.array(
    z.object({
      id: z.string(),
      message: z.string(),
      details: z.array(z.string()).optional(),
    }),
  ),
  hasMore: z.boolean(),
});

/** What TracePass hands out in one go. */
export type NextSubmissions = z.infer<typeof roundAnswer>;

const errorAnswer = z.object({ error: z.string(), message: z.string().optional() });

/** What the tool tells TracePass about itself, shown in the TracePass settings. */
export interface ToolInfo {
  toolVersion: string;
  keyExpiresOn: string;
}

/** TracePass, for one API key. */
export class TracePassClient {
  /**
   * Create the client.
   * @param options what it needs
   * @param options.url the TracePass address
   * @param options.apiKey the API key
   * @param options.transport sends requests
   * @param options.sleep waits between attempts
   */
  public constructor(
    private readonly options: { url: string; apiKey: string; transport: Transport; sleep: Sleep },
  ) {}

  /**
   * The submissions an earlier round did not finish.
   * @param environment which Registry
   * @returns the open submissions, oldest first
   */
  public async listOpen(environment: RegistryEnvironment): Promise<Submission[]> {
    const response = await this.call("GET", `?environment=${environment}`);
    return this.read(response, openAnswer).submissions;
  }

  /**
   * Take the next approved passports.
   * @param environment which Registry
   * @param tool what the tool says about itself
   * @returns the new submissions and what was left out
   */
  public async takeNext(
    environment: RegistryEnvironment,
    tool: ToolInfo,
  ): Promise<NextSubmissions> {
    return this.read(await this.call("POST", "", { environment, ...tool }), roundAnswer);
  }

  /**
   * Report the Registry's task number.
   * @param id the submission
   * @param taskId the task number
   */
  public async reportTask(id: string, taskId: string): Promise<void> {
    await this.report(id, { state: "submitted", taskId });
  }

  /**
   * Report the Registry's decision.
   * @param id the submission
   * @param result the decision
   */
  public async reportResult(id: string, result: SubmissionResult): Promise<void> {
    await this.report(id, result);
  }

  private async report(id: string, body: unknown): Promise<void> {
    const response = await this.call("POST", `/${id}/result`, body);
    if (response.status === 200) return;
    // An earlier report arrived although its answer did not.
    if (errorIn(response)?.error === "submission_closed") return;
    throw this.failure(response);
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<HttpResponse> {
    const { url, apiKey, transport, sleep } = this.options;
    const response = await sendWithRetry(transport, sleep, () => ({
      method,
      url: `${url}/api/v1/registry/submissions${path}`,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    if (response) return response;
    throw new CallFailure(
      "unavailable",
      "TracePass does not answer. The tool tries again later; nothing is lost.",
    );
  }

  private read<T>(response: HttpResponse, shape: z.ZodType<T>): T {
    if (response.status !== 200) throw this.failure(response);
    const answer = shape.safeParse(parseJson(response.body));
    if (answer.success) return answer.data;
    throw new CallFailure(
      "undecided",
      "The answer from TracePass was not understood. Install the latest version of this tool.",
    );
  }

  private failure(response: HttpResponse): CallFailure {
    const said = errorIn(response);
    if (response.status === 401) {
      return new CallFailure(
        "access",
        "TracePass does not accept your API key. Create a new one on the Developer page in TracePass.",
      );
    }
    const isForAPerson = response.status === 402 || response.status === 403;
    const isClosed = said?.error === "registry_environment_not_open";
    return new CallFailure(
      isForAPerson || isClosed ? "access" : "undecided",
      `TracePass: ${said?.message ?? said?.error ?? `status ${String(response.status)}`}`,
    );
  }
}

function errorIn(response: HttpResponse): z.infer<typeof errorAnswer> | null {
  return errorAnswer.safeParse(parseJson(response.body)).data ?? null;
}
