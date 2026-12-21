/** A stand-in for the TracePass API: hands out submissions and takes the results. */
import type { HttpRequest, HttpResponse } from "../../src/infrastructure/http.js";
import { json } from "./mock-registry.js";

export const TRACEPASS = "https://tracepass.test";
export const API_KEY = "tp_test_key_that_must_never_be_shown";

interface Held {
  id: string;
  idempotencyKey: string;
  registryRequest: unknown;
  taskId?: string;
}

/** The mock. */
export class MockTracePass {
  public readonly requests: HttpRequest[] = [];
  public readonly results = new Map<string, unknown>();
  public readonly faults: { path: RegExp; answer: HttpResponse | "no answer" | "lost" }[] = [];
  public leftOut: { id: string; reason: string; message: string; details?: string[] }[] = [];
  /** Groups of addresses still to hand out, one group per call. */
  public readonly approved: string[][] = [];
  public readonly open = new Map<string, Held>();

  /**
   * Answer one request.
   * @param request the request
   * @returns the answer
   */
  public answer = (request: HttpRequest): Promise<HttpResponse> => {
    this.requests.push(request);
    const at = this.faults.findIndex((f) => f.path.test(`${request.method} ${request.url}`));
    const [fault] = at < 0 ? [] : this.faults.splice(at, 1);
    if (fault?.answer === "no answer") return Promise.reject(new Error("connection reset"));
    if (fault && fault.answer !== "lost") return Promise.resolve(fault.answer);
    const answer = this.handle(request);
    // "lost": the work was done, but the answer never arrived.
    return fault ? Promise.reject(new Error("connection reset")) : Promise.resolve(answer);
  };

  private handle(request: HttpRequest): HttpResponse {
    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      return json(401, { error: "Invalid or revoked API key" });
    }
    const result = /\/submissions\/([a-f0-9]{24})\/result$/.exec(request.url);
    if (result) return this.report(result[1] ?? "", JSON.parse(request.body ?? "{}"));
    if (request.method === "GET") return json(200, { submissions: [...this.open.values()] });
    const upis = this.approved.shift();
    const leftOut = this.leftOut.splice(0);
    if (!upis) return json(200, { submissions: [], leftOut, hasMore: false });
    const id = String(this.open.size + this.results.size + 1).padStart(24, "0");
    const held: Held = {
      id,
      idempotencyKey: `tracepass-${id}`,
      registryRequest: {
        productGroup: "BATTERIES",
        productSubGroup: "EVB",
        submissionItems: upis.map((u) => ({ uniqueProductIdentifier: u, granularity: "item" })),
      },
    };
    this.open.set(id, held);
    return json(200, { submissions: [held], leftOut, hasMore: this.approved.length > 0 });
  }

  private report(id: string, body: unknown): HttpResponse {
    const held = this.open.get(id);
    if (!held) return json(409, { error: "submission_closed", message: "Already closed." });
    const { state, taskId } = body as { state: string; taskId?: string };
    if (state === "submitted") {
      held.taskId = taskId;
      return json(200, { id, state });
    }
    this.open.delete(id);
    this.results.set(id, body);
    return json(200, { id, state });
  }
}
