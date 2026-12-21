/**
 * The tool's folder on this computer, one per Registry: its settings, the encrypted private
 * key and, only if you choose so, the two secrets a scheduled run needs.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { NewKeyPair } from "./registry/registry-key.js";

const key = z.object({ file: z.string(), keyId: z.string() });

const settingsShape = z.object({
  /** The service account's Client ID on the Registry website. */
  clientId: z.string().optional(),
  /** The key in use. */
  activeKey: key.extend({ expiresOn: z.iso.date() }).optional(),
  /** A key created here that the Registry has not accepted yet. */
  newKey: key.extend({ publicFile: z.string() }).optional(),
});

/** The settings, without any secret. */
export type Settings = z.infer<typeof settingsShape>;

/** The two secrets, and where each comes from. */
export const SECRETS = {
  apiKey: { variable: "TRACEPASS_API_KEY", file: "tracepass-api-key.txt" },
  passphrase: { variable: "REGISTRY_KEY_PASSPHRASE", file: "registry-key-passphrase.txt" },
} as const;

/** One of the two secrets. */
export type SecretName = keyof typeof SECRETS;

const SETTINGS_FILE = "settings.json";
/** Only the owner of the files may read them. Windows ignores this and uses the folder's rights. */
const OWNER_ONLY = 0o600;

/** The folder. */
export class SettingsFolder {
  /**
   * Use a folder.
   * @param path where it is
   */
  public constructor(public readonly path: string) {}

  /**
   * Read the settings.
   * @returns the settings, empty before the first set-up
   */
  public async load(): Promise<Settings> {
    const text = await this.readIfThere(SETTINGS_FILE);
    if (text === null) return {};
    try {
      return settingsShape.parse(JSON.parse(text));
    } catch {
      throw new Error(`${join(this.path, SETTINGS_FILE)} is damaged. Run "init" again.`);
    }
  }

  /**
   * Save the settings; the old file stays whole until the new one is written.
   * @param settings the settings
   */
  public async save(settings: Settings): Promise<void> {
    await this.write(`${SETTINGS_FILE}.tmp`, `${JSON.stringify(settings, null, 2)}\n`);
    await rename(join(this.path, `${SETTINGS_FILE}.tmp`), join(this.path, SETTINGS_FILE));
  }

  /**
   * Save a new key pair beside the one in use.
   * @param pair the pair
   * @returns where the two files are
   */
  public async saveKeyPair(pair: NewKeyPair): Promise<{ file: string; publicFile: string }> {
    const name = pair.keyId.slice(0, 8);
    const files = { file: `private-key-${name}.pem`, publicFile: `public-key-${name}.pem` };
    await this.write(files.file, pair.privateKey);
    await this.write(files.publicFile, pair.publicKey);
    return files;
  }

  /**
   * Read a private key file.
   * @param file its name in the folder
   * @returns the encrypted key
   */
  public async readKey(file: string): Promise<string> {
    const pem = await this.readIfThere(file);
    if (pem === null) throw new Error(`The key file ${join(this.path, file)} is missing.`);
    return pem;
  }

  /**
   * Save a secret for runs without a person.
   * @param name which secret
   * @param value its value
   */
  public async saveSecret(name: SecretName, value: string): Promise<void> {
    await this.write(SECRETS[name].file, `${value}\n`);
  }

  /**
   * Find a secret: the environment variable, then the file the variable with `_FILE` names,
   * then the file in this folder.
   * @param name which secret
   * @param env the environment variables
   * @returns the secret, or null when it is nowhere
   */
  public async findSecret(
    name: SecretName,
    env: Record<string, string | undefined>,
  ): Promise<string | null> {
    const { variable, file } = SECRETS[name];
    const direct = env[variable]?.trim();
    if (direct) return direct;
    const elsewhere = env[`${variable}_FILE`];
    const text = elsewhere ? await readFile(elsewhere, "utf8") : await this.readIfThere(file);
    const secret = text?.trim() ?? "";
    return secret === "" ? null : secret;
  }

  private async readIfThere(file: string): Promise<string | null> {
    try {
      return await readFile(join(this.path, file), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  private async write(file: string, content: string): Promise<void> {
    await mkdir(this.path, { recursive: true, mode: 0o700 });
    const path = join(this.path, file);
    await writeFile(path, content, { mode: OWNER_ONLY });
    // `mode` counts only for a file that did not exist.
    await chmod(path, OWNER_ONLY);
  }
}
