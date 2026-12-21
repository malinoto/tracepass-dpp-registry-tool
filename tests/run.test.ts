import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { json } from "./support/mock-registry.js";
import { API_KEY } from "./support/mock-tracepass.js";
import { PASSPHRASE, TestWorld } from "./support/world.js";

const A = "https://id.example.eu/01/09506000134352/21/A";
const B = "https://id.example.eu/01/09506000134352/21/B";
const C = "https://id.example.eu/01/09506000134352/21/C";

let world: TestWorld;
beforeEach(async () => {
  world = await TestWorld.create();
  await world.setUp();
  // From here on, a scheduled run: nobody can answer.
  world.isInteractive = false;
  world.lines.length = 0;
});
afterEach(() => world.remove());

const results = (): unknown[] => [...world.tracepass.results.values()];
const output = (): string => world.lines.join("\n");

describe("run", () => {
  it("registers what was approved and reports every registration number", async () => {
    world.tracepass.approved.push([A, B], [C]);
    expect(await world.run("run")).toBe(0);
    expect(world.registry.submissions.map((s) => s.upis)).toEqual([[A, B], [C]]);
    expect(results()).toEqual([
      {
        state: "registered",
        passports: [
          { upi: A, registrationId: "URI-task-1-0" },
          { upi: B, registrationId: "URI-task-1-1" },
        ],
      },
      { state: "registered", passports: [{ upi: C, registrationId: "URI-task-2-0" }] },
    ]);
    expect(output()).toContain("Registered: 3. Refused: 0.");
  });

  it("does nothing when nothing is approved", async () => {
    expect(await world.run("run")).toBe(0);
    expect(world.registry.submissions).toEqual([]);
  });

  it("reports which passport was refused and why", async () => {
    world.tracepass.approved.push([A, B]);
    world.registry.refused = { [B]: "UPI_NOT_RESOLVABLE" };
    expect(await world.run("run")).toBe(0);
    expect(results()).toEqual([
      { state: "failed", passports: [{ upi: B, errorCodes: ["UPI_NOT_RESOLVABLE"] }] },
    ]);
  });

  it("reports a submission the Registry refuses at once", async () => {
    world.tracepass.approved.push([A]);
    world.registry.faults.push({
      path: "/submission",
      answer: json(422, { errors: [{ code: "INVALID_UPI_URL" }] }),
    });
    expect(await world.run("run")).toBe(0);
    expect(results()).toEqual([
      { state: "failed", passports: [], errorCodes: ["INVALID_UPI_URL"] },
    ]);
  });

  it("keeps a submission open while the Registry's content check is unavailable", async () => {
    world.tracepass.approved.push([A]);
    world.registry.faults.push({
      path: "/submission",
      answer: json(422, { errors: [{ code: "SEMANTIC_VALIDATION_UNAVAILABLE" }] }),
    });
    expect(await world.run("run")).toBe(0);
    expect(results()).toEqual([]);
    expect(await world.run("run")).toBe(0);
    expect(world.registry.submissions).toHaveLength(1);
    expect(results()).toHaveLength(1);
  });

  it("waits for a slow decision, and continues in the next run when it takes longer", async () => {
    world.tracepass.approved.push([A]);
    world.registry.pending = 3;
    await world.run("run");
    expect(results()).toHaveLength(1);

    world.tracepass.approved.push([B]);
    world.registry.pending = 20;
    await world.run("run");
    expect(output()).toContain("still deciding");
    expect(results()).toHaveLength(1);
    await world.run("run");
    expect(results()).toHaveLength(2);
    expect(world.registry.submissions).toHaveLength(2);
  });

  it("reads every page of a long result", async () => {
    world.tracepass.approved.push([A, B, C]);
    world.registry.pageSize = 2;
    await world.run("run");
    expect(output()).toContain("Registered: 3.");
  });

  it("shows what was left out and why", async () => {
    world.tracepass.leftOut = [
      { id: "p1", reason: "readiness_blocked", message: "It is blocked.", details: ["No weight."] },
    ];
    await world.run("run");
    expect(output()).toContain("Left out: passport p1. It is blocked.");
    expect(output()).toContain("No weight.");
  });
});

describe("a stop at any point never registers twice", () => {
  const stops: [string, () => void][] = [
    [
      "the Registry took it, but its answer was lost",
      () => {
        const real = world.registry.answer;
        let isFirst = true;
        world.registry.answer = async (request) => {
          const answer = await real(request);
          if (!request.url.endsWith("/submission") || !isFirst) return answer;
          isFirst = false;
          throw new Error("connection reset");
        };
      },
    ],
    [
      "TracePass never heard the task number",
      () => {
        for (let i = 0; i < 4; i++) {
          world.tracepass.faults.push({ path: /POST .*\/result$/, answer: "no answer" });
        }
      },
    ],
    [
      "TracePass took the task number, but its answer was lost",
      () => world.tracepass.faults.push({ path: /POST .*\/result$/, answer: "lost" }),
    ],
    [
      "the Registry stopped answering while deciding",
      () => {
        for (let i = 0; i < 4; i++) {
          world.registry.faults.push({ path: "/tasks/", answer: json(503, {}) });
        }
      },
    ],
    [
      "TracePass handed the passports out, but its answer was lost",
      () => world.tracepass.faults.push({ path: /POST .*\/submissions$/, answer: "lost" }),
    ],
  ];
  it.each(stops)("%s", async (_name, stop) => {
    world.tracepass.approved.push([A]);
    stop();
    await world.run("run");
    await world.run("run");
    expect(world.registry.submissions).toHaveLength(1);
    expect(results()).toEqual([
      { state: "registered", passports: [{ upi: A, registrationId: "URI-task-1-0" }] },
    ]);
  });
});

it("a lost answer to the final report is not a problem", async () => {
  world.tracepass.approved.push([A]);
  world.tracepass.faults.push(
    { path: /POST .*\/result$/, answer: json(200, {}) },
    { path: /POST .*\/result$/, answer: "lost" },
  );
  expect(await world.run("run")).toBe(0);
  expect(output()).toContain("Registered: 1.");
  expect(results()).toHaveLength(1);
});

describe("when a person must act", () => {
  it("a revoked key stops the run and says what to do; nothing is lost", async () => {
    world.tracepass.approved.push([A]);
    world.registry.revokeAll();
    expect(await world.run("run")).toBe(1);
    expect(output()).toContain("does not accept your key");
    expect(world.tracepass.open.size).toBe(1);
  });

  it("a refused API key stops the run", async () => {
    world.env.TRACEPASS_API_KEY = "tp_wrong";
    expect(await world.run("run")).toBe(1);
    expect(output()).toContain("does not accept your API key");
  });

  it("a Free plan is explained in TracePass's own words", async () => {
    world.tracepass.faults.push({
      path: /GET/,
      answer: json(402, { error: "Registering needs a paid plan." }),
    });
    expect(await world.run("run")).toBe(1);
    expect(output()).toContain("Registering needs a paid plan.");
  });

  it("without the secrets a scheduled run says which setting is missing", async () => {
    const other = await TestWorld.create();
    await other.setUp(false);
    other.isInteractive = false;
    expect(await other.run("run")).toBe(1);
    expect(other.lines.at(-1)).toContain("REGISTRY_KEY_PASSPHRASE");
    await other.remove();
  });
});

describe("run --every", () => {
  it("keeps going when a service is down, and stops when the key is refused", async () => {
    world.tracepass.approved.push([A]);
    for (let i = 0; i < 4; i++) world.tracepass.faults.push({ path: /GET/, answer: "no answer" });
    let rounds = 0;
    world.onSleep = (ms) => {
      if (ms !== 15 * 60_000) return;
      rounds++;
      if (rounds === 2) world.env.TRACEPASS_API_KEY = "tp_wrong";
      if (rounds === 2) world.registry.revokeAll();
      if (rounds === 2) world.tracepass.approved.push([B]);
    };
    expect(await world.run("run", "--every", "15m")).toBe(1);
    expect(rounds).toBe(2);
    expect(world.registry.submissions.map((s) => s.upis)).toEqual([[A]]);
    expect(output()).toContain("TracePass does not answer");
  });
});

describe("secrets", () => {
  it("never reach the output, TracePass or the wrong service", async () => {
    world.tracepass.approved.push([A], [B]);
    world.registry.refused = { [B]: "UPI_NOT_RESOLVABLE" };
    await world.run("run");
    world.registry.revokeAll();
    world.tracepass.approved.push([C]);
    await world.run("run");
    await world.run("check");

    const signIns = world.registry.requests
      .filter((r) => r.url.endsWith("/oauth2/token"))
      .map((r) => new URLSearchParams(r.body).get("client_assertion") ?? "");
    expect(signIns.length).toBeGreaterThan(1);
    const seenByTracePass = JSON.stringify(world.tracepass.requests);
    const seenByRegistry = JSON.stringify(world.registry.requests);
    for (const secret of [PASSPHRASE, "PRIVATE KEY", "registry-token-", ...signIns]) {
      expect(output()).not.toContain(secret);
      expect(seenByTracePass).not.toContain(secret);
    }
    expect(output()).not.toContain(API_KEY);
    expect(seenByRegistry).not.toContain(API_KEY);
    expect(seenByRegistry).not.toContain(PASSPHRASE);
  });
});
