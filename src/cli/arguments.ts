/** What the person typed. */
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REGISTRY_ENVIRONMENTS, type RegistryEnvironment } from "../domain/registry-environment.js";

/** The commands. */
export const COMMANDS = ["init", "new-key", "check", "run"] as const;

/** One command. */
export type Command = (typeof COMMANDS)[number];

/** A command with its options. */
export interface Arguments {
  command: Command;
  environment: RegistryEnvironment;
  /** The folder with the settings and the key. */
  folder: string;
  /** `run` only: start a round again after this long. */
  everyMs?: number;
}

/** Shown for `--help` and after a mistake. */
export const HELP = `Registers your battery passports from TracePass in the EU DPP Registry.

Usage: tracepass-dpp-registry-tool <command> [options]

Commands:
  init      Set the tool up: create your Registry key and connect both accounts
  check     Sign in to TracePass and to the Registry; registers nothing
  run       Register the passports you approved in TracePass
  new-key   Replace the Registry key before it expires

Options:
  --environment acceptance|production   Which Registry (acceptance, the test one, by default)
  --every 15m                           run only: repeat after this long (5m to 24h)
  --folder <path>                       Where the settings and the key are kept
  --help, --version

For runs without a person, set TRACEPASS_API_KEY and REGISTRY_KEY_PASSPHRASE, or
TRACEPASS_API_KEY_FILE and REGISTRY_KEY_PASSPHRASE_FILE, or let "init" save them.`;

const UNIT_MS: Record<string, number | undefined> = { m: 60_000, h: 3_600_000 };
const SHORTEST_MS = 5 * 60_000;
const LONGEST_MS = 24 * 3_600_000;

/** A mistake in what was typed; its message says what to type. */
export class UsageError extends Error {}

const isOneOf = <T extends string>(list: readonly T[], value: string | undefined): value is T =>
  list.some((x) => x === value);

function durationOf(text: string): number {
  const [, amount, unit] = /^(\d+)([mh])$/.exec(text) ?? [];
  const ms = Number(amount) * (UNIT_MS[unit ?? ""] ?? Number.NaN);
  if (ms >= SHORTEST_MS && ms <= LONGEST_MS) return ms;
  throw new UsageError(`"--every ${text}" does not work. Use for example 15m or 2h (5m to 24h).`);
}

/**
 * Read the command line.
 * @param argv the words after the program's name
 * @returns the command, or which text to show
 * @throws {UsageError} when something does not fit
 */
export function readArguments(argv: readonly string[]): Arguments | "help" | "version" {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        environment: { type: "string", default: "acceptance" },
        every: { type: "string" },
        folder: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "Unknown option.");
  }
  const { values, positionals } = parsed;
  if (values.version) return "version";
  if (values.help || positionals.length === 0) return "help";
  const [command, extra] = positionals;
  if (!isOneOf(COMMANDS, command)) throw new UsageError(`Unknown command "${String(command)}".`);
  if (extra !== undefined) {
    // On purpose there is no way to name a passport or a file: the approval is in TracePass.
    throw new UsageError(`"${command}" takes no "${extra}". Approve passports in TracePass.`);
  }
  if (!isOneOf(REGISTRY_ENVIRONMENTS, values.environment)) {
    throw new UsageError(`--environment is "acceptance" or "production".`);
  }
  if (values.every !== undefined && command !== "run") {
    throw new UsageError(`--every works only with "run".`);
  }
  return {
    command,
    environment: values.environment,
    folder: values.folder ?? join(homedir(), ".tracepass-registry", values.environment),
    ...(values.every === undefined ? {} : { everyMs: durationOf(values.every) }),
  };
}
