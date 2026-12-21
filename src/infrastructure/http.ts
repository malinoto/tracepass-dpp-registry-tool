/** The one place that touches the network. */

/** One request. */
export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** One answer. */
export interface HttpResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: string;
}

/** Sends one request; throws when nobody answers. */
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

const TIMEOUT_MS = 20_000;

/**
 * Send a request with Node's own client. A redirect is refused: neither service redirects
 * its API, and following one would carry the sign-in elsewhere.
 * @param request the request
 * @returns the answer
 */
export async function fetchTransport(request: HttpRequest): Promise<HttpResponse> {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.text(),
  };
}

/** Waits; replaced in tests. */
export type Sleep = (ms: number) => Promise<void>;

/**
 * Read a body as JSON.
 * @param body the body
 * @returns the value, or undefined when it is not JSON
 */
export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

const ATTEMPTS = 4;
const FIRST_PAUSE_MS = 1000;
const LONGEST_PAUSE_MS = 30_000;

function pauseAfter(attempt: number, response: HttpResponse | null): number {
  const asked = Number(response?.headers["retry-after"]) * 1000;
  const wanted = asked > 0 ? asked : FIRST_PAUSE_MS * 2 ** (attempt - 1);
  return Math.min(wanted, LONGEST_PAUSE_MS);
}

/**
 * Send a request and try again, with growing pauses, while nobody answers or the service is
 * busy. Only for requests that are safe to repeat.
 * @param transport sends one request
 * @param sleep waits
 * @param makeRequest builds the request anew for each attempt
 * @returns the answer, or null when every attempt failed
 */
export async function sendWithRetry(
  transport: Transport,
  sleep: Sleep,
  makeRequest: () => HttpRequest,
): Promise<HttpResponse | null> {
  for (let attempt = 1; ; attempt++) {
    let response: HttpResponse | null = null;
    try {
      response = await transport(makeRequest());
    } catch {
      // Nobody answered. The cause may name the request, so it is not kept.
    }
    const isBusy = response === null || response.status === 429 || response.status >= 500;
    if (!isBusy) return response;
    if (attempt === ATTEMPTS) return null;
    await sleep(pauseAfter(attempt, response));
  }
}
