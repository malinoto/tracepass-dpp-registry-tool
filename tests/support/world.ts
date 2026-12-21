/** The outside world of a test: both mocks, a scripted person and a folder of its own. */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../src/cli/main.js";
import type { World } from "../../src/cli/session.js";
import { MockRegistry, NOW, REGISTRY } from "./mock-registry.js";
import { API_KEY, MockTracePass, TRACEPASS } from "./mock-tracepass.js";

export const PASSPHRASE = "a passphrase that must never be shown";
export const CLIENT_ID = "client-sa-test";
export const EXPIRES_ON = "2028-01-10";

/** The outside of one test. */
export class TestWorld {
  public readonly registry = new MockRegistry();
  public readonly tracepass = new MockTracePass();
  public readonly lines: string[] = [];
  public readonly env: Record<string, string | undefined> = {};
  public isInteractive = true;
  /** Called on every wait. */
  public onSleep: ((ms: number) => void) | undefined;
  /** What the person types, by a word of the question. */
  public answers: [string, string | (() => string | Promise<string>)][] = [];

  // Only `create` makes one, so every world has a folder.
  private constructor(public readonly folder: string) {}

  /**
   * A new world.
   * @returns the world, with an empty folder
   */
  public static async create(): Promise<TestWorld> {
    return new TestWorld(await mkdtemp(join(tmpdir(), "registry-tool-")));
  }

  /** Delete the folder. */
  public async remove(): Promise<void> {
    await rm(this.folder, { recursive: true, force: true });
  }

  /**
   * Run the program.
   * @param args what is typed after its name
   * @returns the exit code
   */
  public run(...args: string[]): Promise<number> {
    return main([...args, "--folder", this.folder], this.world());
  }

  /**
   * Go through `init` as a person would.
   * @param shouldSaveSecrets the answer to the last question
   * @returns the exit code
   */
  public async setUp(shouldSaveSecrets = true): Promise<number> {
    this.answers = [
      ["API key", API_KEY],
      ["Passphrase", PASSPHRASE],
      ["passphrase again", PASSPHRASE],
      [
        "Client ID",
        async () => {
          this.registry.addServiceAccount(CLIENT_ID, await this.newestPublicKey());
          return CLIENT_ID;
        },
      ],
      ["expiry date", EXPIRES_ON],
      ["Save them", shouldSaveSecrets ? "yes" : "no"],
    ];
    return this.run("init");
  }

  /**
   * The public key file the person would upload.
   * @returns its content
   */
  public async newestPublicKey(): Promise<string> {
    const settings = JSON.parse(await readFile(join(this.folder, "settings.json"), "utf8")) as {
      newKey?: { publicFile: string };
    };
    return readFile(join(this.folder, settings.newKey?.publicFile ?? ""), "utf8");
  }

  /**
   * The files in the folder.
   * @returns their names, sorted
   */
  public async files(): Promise<string[]> {
    return (await readdir(this.folder)).sort();
  }

  private world(): World {
    const answer = async (question: string): Promise<string> => {
      const at = this.answers.findIndex(([word]) => question.includes(word));
      const [found] = at < 0 ? [] : this.answers.splice(at, 1);
      if (!found) throw new Error(`nobody answers "${question}"`);
      return typeof found[1] === "string" ? found[1] : found[1]();
    };
    return {
      terminal: {
        isInteractive: this.isInteractive,
        say: (line) => {
          this.lines.push(line);
        },
        ask: answer,
        askSecret: answer,
      },
      env: this.env,
      transport: (request) => {
        const { origin } = new URL(request.url);
        if (origin === TRACEPASS) return this.tracepass.answer(request);
        if (origin === REGISTRY.apiUrl || origin === REGISTRY.issuer) {
          return this.registry.answer(request);
        }
        throw new Error(`the tool called ${origin}`);
      },
      sleep: (ms) => {
        this.onSleep?.(ms);
        return Promise.resolve();
      },
      now: () => NOW,
      tracepassUrl: TRACEPASS,
      endpoints: { acceptance: REGISTRY, production: REGISTRY },
    };
  }
}
