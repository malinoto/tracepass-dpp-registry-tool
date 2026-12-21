/** Talks to the EU DPP Registry: signs in, submits, reads results. */
import { randomUUID } from "node:crypto";
import { CallFailure } from "../../domain/failure.js";
import type { RegistryEndpoints } from "../../domain/registry-environment.js";
import type { RegistryTask, Submission } from "../../domain/submission.js";
import {
  parseJson,
  sendWithRetry,
  type HttpResponse,
  type Sleep,
  type Transport,
} from "../http.js";
import {
  acceptedAnswer,
  codesIn,
  itemsAnswer,
  taskAnswer,
  tokenAnswer,
} from "./registry-answers.js";
import type { RegistryKey } from "./registry-key.js";

/** A token is renewed this long before it ends. */
const RENEW_BEFORE_MS = 60_000;
/** The largest page the Registry serves, and the most passports in one submission. */
const PAGE_SIZE = 100;
/** The Registry's check of the passport content is off: not a fault of the passport. */
const CHECK_UNAVAILABLE = "SEMANTIC_VALIDATION_UNAVAILABLE";

const noAnswer = (): CallFailure =>
  new CallFailure("unavailable", "The Registry does not answer. The tool tries again later.");
const unclear = (what: string): CallFailure =>
  new CallFailure("undecided", `The Registry's answer was not understood (${what}).`);

/** The Registry, for one service account. */
export class RegistryClient {
  private token: { value: string; until: number } | null = null;

  /**
   * Create the client.
   * @param options what it needs
   * @param options.endpoints the Registry's addresses
   * @param options.clientId the service account's Client ID
   * @param options.key the private key
   * @param options.transport sends requests
   * @param options.sleep waits between attempts
   * @param options.now the clock
   */
  public constructor(
    private readonly options: {
      endpoints: RegistryEndpoints;
      clientId: string;
      key: RegistryKey;
      transport: Transport;
      sleep: Sleep;
      now: () => Date;
    },
  ) {}

  /** Sign in and read the list of product groups. It registers nothing. */
  public async check(): Promise<void> {
    const { apiUrl } = this.options.endpoints;
    const response = await this.call({ method: "GET", url: `${apiUrl}/api/v1/dpp/product-groups` });
    if (response.status !== 200) throw unclear(`status ${String(response.status)}`);
  }

  /**
   * Send a submission. Sending the same one again returns the same task.
   * @param submission the submission
   * @returns the Registry's task number
   */
  public async submit(submission: Submission): Promise<string> {
    const response = await this.call({
      method: "POST",
      url: `${this.options.endpoints.apiUrl}/api/v1/dpp/submission`,
      headers: {
        "content-type": "application/json",
        "idempotency-key": submission.idempotencyKey,
        "x-correlation-id": randomUUID(),
      },
      body: JSON.stringify(submission.registryRequest),
    });
    const body = parseJson(response.body);
    if (response.status === 202) {
      const accepted = acceptedAnswer.safeParse(body);
      if (!accepted.success) throw unclear("no task number");
      return accepted.data.taskId;
    }
    const codes = codesIn(body);
    const isRefusal = [400, 413, 422].includes(response.status) && codes.length > 0;
    if (isRefusal && !codes.includes(CHECK_UNAVAILABLE)) {
      throw new CallFailure("refused", "The Registry refused the submission.", codes);
    }
    throw unclear([`status ${String(response.status)}`, ...codes].join(", "));
  }

  /**
   * Read a submission's result.
   * @param taskId the task number
   * @returns the task; its items only once it is completed
   */
  public async readTask(taskId: string): Promise<RegistryTask> {
    const url = `${this.options.endpoints.dashboardUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`;
    const task = taskAnswer.safeParse(await this.readJson(url));
    if (!task.success) throw unclear("task");
    const { status, outcome } = task.data;
    const result = outcome?.outcomeResult;
    return {
      status,
      ...(result === "SUCCEEDED" || result === "FAILED" ? { outcome: result } : {}),
      items: status === "COMPLETED" ? await this.readItems(url) : [],
    };
  }

  private async readItems(taskUrl: string): Promise<RegistryTask["items"]> {
    const items: RegistryTask["items"] = [];
    // The Registry may serve smaller pages than asked for, but never an empty one before the end.
    for (let page = 0; page < PAGE_SIZE; page++) {
      const query = `page=${String(page)}&size=${String(PAGE_SIZE)}`;
      const answer = itemsAnswer.safeParse(await this.readJson(`${taskUrl}/items?${query}`));
      if (!answer.success) throw unclear("task items");
      items.push(...answer.data.content);
      if (items.length >= answer.data.totalElements) return items;
      if (answer.data.content.length === 0) break;
    }
    throw unclear("incomplete list of task items");
  }

  private async readJson(url: string): Promise<unknown> {
    const response = await this.call({ method: "GET", url });
    if (response.status !== 200) throw unclear(`status ${String(response.status)}`);
    return parseJson(response.body);
  }

  private async call(request: {
    method: "GET" | "POST";
    url: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<HttpResponse> {
    for (const isLastTry of [false, true]) {
      const token = await this.signedIn();
      const response = await sendWithRetry(this.options.transport, this.options.sleep, () => ({
        ...request,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          ...request.headers,
        },
      }));
      if (!response) throw noAnswer();
      if (response.status !== 401 && response.status !== 403) return response;
      // The token may have been withdrawn early: sign in once more before giving up.
      this.token = null;
      if (isLastTry) break;
    }
    throw new CallFailure(
      "access",
      "The Registry does not let this service account do this. Check that your organisation is verified and that the account has the three roles: Register DPPs, Read Activity Dashboard, Read DPP Registrations.",
    );
  }

  private async signedIn(): Promise<string> {
    const { endpoints, clientId, key, transport, sleep, now } = this.options;
    if (this.token && now().getTime() < this.token.until) return this.token.value;
    const response = await sendWithRetry(transport, sleep, () => ({
      method: "POST",
      url: endpoints.tokenUrl,
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        // Signed anew for each attempt: the Registry accepts each one once.
        client_assertion: key.signIn(clientId, endpoints.issuer, now()),
        client_id: clientId,
        resource: `${endpoints.issuer}/resources/dpp/registry`,
      }).toString(),
    }));
    if (!response) throw noAnswer();
    if ([400, 401, 403].includes(response.status)) {
      throw new CallFailure(
        "access",
        "The Registry does not accept your key. Check the Client ID, that you uploaded this key's public file, and that the key is not expired or revoked on the Registry website.",
      );
    }
    const answer = tokenAnswer.safeParse(parseJson(response.body));
    if (response.status !== 200 || !answer.success) throw unclear("sign-in");
    this.token = {
      value: answer.data.access_token,
      until: now().getTime() + answer.data.expires_in * 1000 - RENEW_BEFORE_MS,
    };
    return this.token.value;
  }
}
