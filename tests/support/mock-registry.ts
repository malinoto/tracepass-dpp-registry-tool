/** A stand-in for the EU DPP Registry: sign-in, submission and results, as it answers them. */
import { createPublicKey, type KeyObject } from "node:crypto";
import { jwtVerify } from "jose";
import type { RegistryEndpoints } from "../../src/domain/registry-environment.js";
import type { HttpRequest, HttpResponse } from "../../src/infrastructure/http.js";
import { keyIdOf } from "../../src/infrastructure/registry/registry-key.js";

export const REGISTRY: RegistryEndpoints = {
  apiUrl: "https://registry.test",
  dashboardUrl: "https://registry.test/dashboard",
  issuer: "https://auth.registry.test",
  tokenUrl: "https://auth.registry.test/oauth2/token",
  websiteUrl: "https://website.registry.test",
};

/**
 * A JSON answer.
 * @param status the HTTP status
 * @param body the value
 * @returns the answer
 */
export const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

interface Task {
  /** How many times it still answers "processing". */
  pending: number;
  upis: string[];
  /** Codes per refused address; empty means the whole submission succeeds. */
  refused: Record<string, string>;
}

/** The mock. Set its fields to make it behave differently. */
export class MockRegistry {
  public readonly submissions: { key: string; upis: string[] }[] = [];
  public readonly requests: HttpRequest[] = [];
  /** Answers given instead of the normal ones, first in first out, by path. */
  public readonly faults: { path: string; answer: HttpResponse | "no answer" }[] = [];
  public refused: Record<string, string> = {};
  public pending = 0;
  public pageSize = 100;
  private readonly clients = new Map<string, KeyObject>();
  private readonly tasks = new Map<string, Task>();
  private readonly keys = new Map<string, { body: string; taskId: string }>();
  private readonly usedSignIns = new Set<string>();
  private tokens = 0;

  /**
   * What the person does on the website.
   * @param clientId the Client ID it gives
   * @param publicKeyPem the uploaded file
   * @returns the Key ID the website proposes
   */
  public addServiceAccount(clientId: string, publicKeyPem: string): string {
    const key = createPublicKey(publicKeyPem);
    this.clients.set(clientId, key);
    return keyIdOf(key);
  }

  /** The key was revoked on the website. */
  public revokeAll(): void {
    this.clients.clear();
    this.tokens += 1000;
  }

  /**
   * Answer one request.
   * @param request the request
   * @returns the answer
   */
  public answer = async (request: HttpRequest): Promise<HttpResponse> => {
    this.requests.push(request);
    const url = new URL(request.url);
    const at = this.faults.findIndex((f) => url.pathname.includes(f.path));
    if (at >= 0) {
      const [fault] = this.faults.splice(at, 1);
      if (fault?.answer === "no answer") throw new Error("connection reset");
      if (fault) return fault.answer;
    }
    if (request.url === REGISTRY.tokenUrl) return this.signIn(request);
    if (request.headers.authorization !== `Bearer registry-token-${String(this.tokens)}`) {
      return json(401, { error: "unauthorized" });
    }
    if (url.pathname === "/api/v1/dpp/product-groups") return json(200, []);
    if (url.pathname === "/api/v1/dpp/submission") return this.submit(request);
    return this.result(url);
  };

  private async signIn(request: HttpRequest): Promise<HttpResponse> {
    const form = new URLSearchParams(request.body);
    const clientId = form.get("client_id") ?? "";
    const key = this.clients.get(clientId);
    const isWellFormed =
      form.get("grant_type") === "client_credentials" &&
      form.get("resource") === `${REGISTRY.issuer}/resources/dpp/registry` &&
      form.get("client_assertion_type") ===
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
    if (!key || !isWellFormed) return json(401, { error: "invalid_client" });
    try {
      const { payload, protectedHeader } = await jwtVerify(
        form.get("client_assertion") ?? "",
        key,
        {
          issuer: clientId,
          subject: clientId,
          audience: REGISTRY.issuer,
          typ: "client-authentication+jwt",
          currentDate: NOW,
        },
      );
      const lifetime = (payload.exp ?? 0) - (payload.iat ?? 0);
      const isFresh = payload.jti !== undefined && !this.usedSignIns.has(payload.jti);
      if (!isFresh || lifetime < 60 || lifetime > 120 || protectedHeader.kid !== keyIdOf(key)) {
        return json(401, { error: "invalid_client" });
      }
      this.usedSignIns.add(payload.jti ?? "");
    } catch {
      return json(401, { error: "invalid_client" });
    }
    this.tokens++;
    return json(200, {
      access_token: `registry-token-${String(this.tokens)}`,
      token_type: "Bearer",
      expires_in: 900,
    });
  }

  private submit(request: HttpRequest): HttpResponse {
    const key = request.headers["idempotency-key"] ?? "";
    const body = request.body ?? "";
    const earlier = this.keys.get(key);
    if (earlier) {
      return earlier.body === body
        ? json(202, { taskId: earlier.taskId })
        : json(409, { code: "IDEMPOTENCY_CONFLICT" });
    }
    const { submissionItems } = JSON.parse(body) as {
      submissionItems: { uniqueProductIdentifier: string }[];
    };
    const upis = submissionItems.map((i) => i.uniqueProductIdentifier);
    const taskId = `task-${String(this.tasks.size + 1)}`;
    const refused = Object.fromEntries(
      Object.entries(this.refused).filter(([upi]) => upis.includes(upi)),
    );
    this.tasks.set(taskId, { pending: this.pending, upis, refused });
    this.keys.set(key, { body, taskId });
    this.submissions.push({ key, upis });
    return json(202, { taskId, updatedAt: null });
  }

  private result(url: URL): HttpResponse {
    const [, taskId, items] =
      /^\/dashboard\/api\/v1\/tasks\/([^/]+)(\/items)?$/.exec(url.pathname) ?? [];
    const task = this.tasks.get(taskId ?? "");
    if (!task) return json(404, {});
    const isRefused = Object.keys(task.refused).length > 0;
    if (!items) {
      if (task.pending > 0) {
        task.pending--;
        return json(200, { taskId, status: "PROCESSING", outcome: null });
      }
      return json(200, {
        taskId,
        status: "COMPLETED",
        outcome: { outcomeResult: isRefused ? "FAILED" : "SUCCEEDED" },
      });
    }
    const page = Number(url.searchParams.get("page"));
    const size = Math.min(Number(url.searchParams.get("size")), this.pageSize);
    const content = task.upis.slice(page * size, (page + 1) * size).map((upi, n) => {
      const code = task.refused[upi];
      return {
        outcomeDetails: code ? [{ code, message: "" }] : null,
        specificTaskItemData: {
          uniqueProductIdentifier: upi,
          uniqueRegistrationIdentifier: isRefused
            ? null
            : `URI-${String(taskId)}-${String(page * size + n)}`,
        },
      };
    });
    return json(200, { content, page, size, totalElements: task.upis.length });
  }
}

/** The clock of every test. */
export const NOW = new Date("2027-01-10T08:00:00Z");
