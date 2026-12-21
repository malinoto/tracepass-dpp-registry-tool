/** Opens the two accounts with the settings and secrets of one folder. */
import {
  REGISTRY_ENDPOINTS,
  type RegistryEndpoints,
  type RegistryEnvironment,
} from "../domain/registry-environment.js";
import { fetchTransport, type Sleep, type Transport } from "../infrastructure/http.js";
import { RegistryClient } from "../infrastructure/registry/registry-client.js";
import { RegistryKey } from "../infrastructure/registry/registry-key.js";
import { SECRETS, SettingsFolder, type SecretName } from "../infrastructure/settings-folder.js";
import { TRACEPASS_URL, TracePassClient } from "../infrastructure/tracepass-client.js";
import type { Terminal } from "./terminal.js";

/** Everything outside the program, so tests can replace it. */
export interface World {
  terminal: Terminal;
  env: Record<string, string | undefined>;
  transport: Transport;
  sleep: Sleep;
  now: () => Date;
  tracepassUrl: string;
  endpoints: Record<RegistryEnvironment, RegistryEndpoints>;
}

/**
 * The real world.
 * @param terminal the person at the keyboard
 * @returns the network, the clock and the fixed addresses
 */
export function realWorld(terminal: Terminal): World {
  return {
    terminal,
    env: process.env,
    transport: fetchTransport,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    tracepassUrl: TRACEPASS_URL,
    endpoints: REGISTRY_ENDPOINTS,
  };
}

/** Something a person must do first; its message says what. */
export class SetupError extends Error {}

const SECRET_QUESTION: Record<SecretName, string> = {
  apiKey: "TracePass API key (starts with tp_; what you type is not shown):",
  passphrase: "Passphrase of the Registry key (what you type is not shown):",
};

/** One run's access to the folder and the two accounts. */
export class Session {
  private readonly secrets = new Map<SecretName, string>();

  /**
   * Start a session.
   * @param world the outside
   * @param environment which Registry
   * @param folder the settings folder
   */
  public constructor(
    public readonly world: World,
    public readonly environment: RegistryEnvironment,
    public readonly folder: SettingsFolder,
  ) {}

  /**
   * A secret: found, or asked for once.
   * @param name which secret
   * @returns its value
   */
  public async secret(name: SecretName): Promise<string> {
    const { terminal, env } = this.world;
    const known = this.secrets.get(name) ?? (await this.folder.findSecret(name, env));
    if (!known && !terminal.isInteractive) {
      throw new SetupError(
        `Nobody is here to type the ${name === "apiKey" ? "API key" : "passphrase"}. Set ${SECRETS[name].variable} or ${SECRETS[name].variable}_FILE.`,
      );
    }
    const value = known ?? (await terminal.askSecret(SECRET_QUESTION[name]));
    this.keepSecret(name, value);
    return value;
  }

  /**
   * Remember a secret until the program ends.
   * @param name which secret
   * @param value its value
   */
  public keepSecret(name: SecretName, value: string): void {
    this.secrets.set(name, value);
  }

  /**
   * TracePass, signed in with the API key.
   * @returns the client
   */
  public async tracepass(): Promise<TracePassClient> {
    const { transport, sleep, tracepassUrl } = this.world;
    const apiKey = await this.secret("apiKey");
    return new TracePassClient({ url: tracepassUrl, apiKey, transport, sleep });
  }

  /**
   * The Registry, for one of the folder's keys.
   * @param clientId the service account's Client ID
   * @param keyFile the key's file name
   * @returns the client
   */
  public async registry(clientId: string, keyFile: string): Promise<RegistryClient> {
    const { transport, sleep, now, endpoints } = this.world;
    const key = RegistryKey.open(
      await this.folder.readKey(keyFile),
      await this.secret("passphrase"),
    );
    if (!key) throw new SetupError("This passphrase does not open the Registry key.");
    return new RegistryClient({
      endpoints: endpoints[this.environment],
      clientId,
      key,
      transport,
      sleep,
      now,
    });
  }
}
