/** The command line program. */
import packageJson from "../../package.json" with { type: "json" };
import { runRound, type RoundSummary } from "../application/run-round.js";
import { CallFailure } from "../domain/failure.js";
import { REGISTRY_NAME } from "../domain/registry-environment.js";
import type { RegistryClient } from "../infrastructure/registry/registry-client.js";
import { SettingsFolder } from "../infrastructure/settings-folder.js";
import type { TracePassClient } from "../infrastructure/tracepass-client.js";
import { HELP, readArguments, UsageError, type Arguments } from "./arguments.js";
import { Session, SetupError, type World } from "./session.js";
import { init, newKey } from "./set-up.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** From this many days before the key expires, every run says so. */
const WARN_DAYS = 60;

interface Ready {
  registry: RegistryClient;
  tracepass: TracePassClient;
  keyId: string;
  expiresOn: string;
  clientId: string;
}

// Opens both accounts of a folder that has been set up, and says when its key ends soon.
async function open(session: Session): Promise<Ready> {
  const { activeKey, clientId } = await session.folder.load();
  if (!activeKey || !clientId) {
    throw new SetupError(`The tool is not set up in ${session.folder.path}. Use "init" first.`);
  }
  const { terminal, now } = session.world;
  const daysLeft = Math.ceil((Date.parse(activeKey.expiresOn) - now().getTime()) / DAY_MS);
  if (daysLeft <= WARN_DAYS) {
    terminal.say(
      daysLeft < 0
        ? `Your Registry key expired on ${activeKey.expiresOn}. Use "new-key" to replace it.`
        : `Your Registry key expires on ${activeKey.expiresOn}. Use "new-key" before that day.`,
    );
  }
  return {
    registry: await session.registry(clientId, activeKey.file),
    tracepass: await session.tracepass(),
    keyId: activeKey.keyId,
    expiresOn: activeKey.expiresOn,
    clientId,
  };
}

async function check(session: Session): Promise<void> {
  const { terminal } = session.world;
  const ready = await open(session);
  terminal.say(`Folder: ${session.folder.path}`);
  terminal.say(`Client ID: ${ready.clientId}`);
  terminal.say(`Key ID: ${ready.keyId}, expires on ${ready.expiresOn}`);
  const waiting = await ready.tracepass.listOpen(session.environment);
  terminal.say(`TracePass: signed in. Unfinished submissions: ${String(waiting.length)}.`);
  await ready.registry.check();
  terminal.say(`Signed in to ${REGISTRY_NAME[session.environment]}. Nothing was registered.`);
}

const summaryLine = (s: RoundSummary): string =>
  `Done. Registered: ${String(s.registered)}. Refused: ${String(s.refused)}. ` +
  `Left out: ${String(s.leftOut)}. Waiting: ${String(s.waiting)}.`;

async function runOnce(session: Session, ready: Ready): Promise<void> {
  const { world, environment } = session;
  const { registry, tracepass, expiresOn } = ready;
  const say = (line: string): void => {
    world.terminal.say(`${world.now().toISOString()} ${line}`);
  };
  const summary = await runRound({
    environment,
    registry,
    passports: {
      listOpen: (e) => tracepass.listOpen(e),
      takeNext: (e) =>
        tracepass.takeNext(e, { toolVersion: packageJson.version, keyExpiresOn: expiresOn }),
      reportTask: (id, taskId) => tracepass.reportTask(id, taskId),
      reportResult: (id, result) => tracepass.reportResult(id, result),
    },
    say,
    sleep: world.sleep,
  });
  say(summaryLine(summary));
}

async function run(session: Session, everyMs: number | undefined): Promise<void> {
  const ready = await open(session);
  if (everyMs === undefined) {
    await runOnce(session, ready);
    return;
  }
  for (;;) {
    try {
      await runOnce(session, ready);
    } catch (error) {
      // A service that is down comes back; a refused key does not, so that one ends the program.
      if (!(error instanceof CallFailure) || error.kind === "access") throw error;
      session.world.terminal.say(`${session.world.now().toISOString()} ${error.message}`);
    }
    await session.world.sleep(everyMs);
  }
}

async function start(args: Arguments, world: World): Promise<void> {
  const session = new Session(world, args.environment, new SettingsFolder(args.folder));
  switch (args.command) {
    case "init":
      return init(session);
    case "new-key":
      return newKey(session);
    case "check":
      return check(session);
    case "run":
      return run(session, args.everyMs);
  }
}

/**
 * Run the program.
 * @param argv the words after the program's name
 * @param world the outside
 * @returns the exit code: 0 when it worked, 1 when not, 2 for a mistake in what was typed
 */
export async function main(argv: readonly string[], world: World): Promise<number> {
  const { terminal } = world;
  try {
    const args = readArguments(argv);
    if (args === "help") terminal.say(HELP);
    else if (args === "version") terminal.say(packageJson.version);
    else await start(args, world);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      terminal.say(`${error.message}\n\n${HELP}`);
      return 2;
    }
    // Known failures carry a sentence for a person; anything else is a fault of this tool.
    const isKnown = error instanceof CallFailure || error instanceof SetupError;
    const message = error instanceof Error ? error.message : "unknown";
    terminal.say(isKnown ? message : `Something went wrong: ${message}`);
    return 1;
  }
}
