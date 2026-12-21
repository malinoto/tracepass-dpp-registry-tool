import { stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_KEY } from "./support/mock-tracepass.js";
import { CLIENT_ID, EXPIRES_ON, PASSPHRASE, TestWorld } from "./support/world.js";

let world: TestWorld;
beforeEach(async () => {
  world = await TestWorld.create();
});
afterEach(() => world.remove());

describe("init", () => {
  it("creates the key, connects both accounts and leaves a tool that works", async () => {
    expect(await world.setUp()).toBe(0);
    expect(world.lines.at(-1)).toContain("Ready.");
    world.lines.length = 0;
    expect(await world.run("check")).toBe(0);
    expect(world.lines.join("\n")).toContain("Nothing was registered.");
    expect(world.registry.submissions).toEqual([]);
  });

  it("shows the Key ID the Registry website will propose", async () => {
    await world.setUp();
    const proposed = world.registry.addServiceAccount("other", await publicKeyOf(world));
    expect(world.lines.join("\n")).toContain(proposed);
  });

  it("saves the two secrets only when asked to", async () => {
    await world.setUp(false);
    expect((await world.files()).filter((f) => f.endsWith(".txt"))).toEqual([]);
  });

  it("stopping at the Client ID and starting again keeps the same key", async () => {
    world.answers = [
      ["API key", API_KEY],
      ["Passphrase", PASSPHRASE],
      ["passphrase again", PASSPHRASE],
    ];
    expect(await world.run("init")).toBe(1);
    const before = await world.files();
    const publicKey = await world.newestPublicKey();
    world.answers = [
      ["API key", API_KEY],
      ["Client ID", () => (world.registry.addServiceAccount(CLIENT_ID, publicKey), CLIENT_ID)],
      ["expiry date", EXPIRES_ON],
      ["Passphrase", PASSPHRASE],
      ["Save them", "no"],
    ];
    expect(await world.run("init")).toBe(0);
    expect(await world.files()).toEqual(before);
  });

  it("does not start using a key the Registry refuses", async () => {
    world.answers = [
      ["API key", API_KEY],
      ["Passphrase", PASSPHRASE],
      ["passphrase again", PASSPHRASE],
      ["Client ID", "client-sa-wrong"],
      ["expiry date", EXPIRES_ON],
    ];
    expect(await world.run("init")).toBe(1);
    expect(world.lines.join("\n")).toContain("does not accept your key");
    expect(await world.run("check")).toBe(1);
    expect(world.lines.at(-1)).toContain('Use "init" first');
  });

  it("asks again for a short or mistyped passphrase and a past date", async () => {
    world.answers = [
      ["API key", API_KEY],
      ["Passphrase", "short"],
      ["Passphrase", PASSPHRASE],
      ["passphrase again", "something else"],
      ["Passphrase", PASSPHRASE],
      ["passphrase again", PASSPHRASE],
      [
        "Client ID",
        async () => {
          world.registry.addServiceAccount(CLIENT_ID, await world.newestPublicKey());
          return CLIENT_ID;
        },
      ],
      ["expiry date", "2026-01-01"],
      ["expiry date", "31.12.2027"],
      ["expiry date", EXPIRES_ON],
      ["Save them", "no"],
    ];
    expect(await world.run("init")).toBe(0);
    expect(world.answers).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("only the owner can read the files", async () => {
    await world.setUp();
    for (const file of await world.files()) {
      expect((await stat(join(world.folder, file))).mode & 0o077, file).toBe(0);
    }
  });

  it("refuses to run where nobody can answer", async () => {
    world.isInteractive = false;
    expect(await world.run("init")).toBe(1);
    expect(world.lines.at(-1)).toContain("Run it yourself");
  });
});

describe("new-key", () => {
  it("can move to another service account, for example one with the right roles", async () => {
    await world.setUp();
    world.answers = [
      [
        "Client ID",
        async () => {
          world.registry.addServiceAccount("client-sa-other", await world.newestPublicKey());
          return "client-sa-other";
        },
      ],
      ["expiry date", EXPIRES_ON],
    ];
    expect(await world.run("new-key")).toBe(0);
    expect(await world.run("check")).toBe(0);
    expect(world.lines).toContain("Client ID: client-sa-other");
  });

  it("replaces the key only after the Registry accepted the new one", async () => {
    await world.setUp();
    const before = await world.files();
    world.answers = [
      ["Client ID", ""],
      ["expiry date", EXPIRES_ON],
    ];
    // The new key is not on the website yet: the old one stays in use.
    expect(await world.run("new-key")).toBe(1);
    expect(await world.run("check")).toBe(0);

    world.registry.addServiceAccount(CLIENT_ID, await world.newestPublicKey());
    world.answers = [
      ["Client ID", ""],
      ["expiry date", EXPIRES_ON],
    ];
    world.lines.length = 0;
    expect(await world.run("new-key")).toBe(0);
    expect(world.lines.join("\n")).toContain("revoke the old key");
    expect(await world.run("check")).toBe(0);
    // The old key's files are the person's to delete.
    expect(await world.files()).toEqual(expect.arrayContaining(before));
  });
});

async function publicKeyOf(w: TestWorld): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const file = (await w.files()).find((f) => f.startsWith("public-key")) ?? "";
  return readFile(join(w.folder, file), "utf8");
}
