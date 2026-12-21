/** `init` and `new-key`: create a key, let the person add it on the Registry website, try it. */
import { join } from "node:path";
import { z } from "zod";
import { CallFailure } from "../domain/failure.js";
import { REGISTRY_NAME } from "../domain/registry-environment.js";
import { createKeyPair, RegistryKey } from "../infrastructure/registry/registry-key.js";
import type { Settings } from "../infrastructure/settings-folder.js";
import { SetupError, type Session } from "./session.js";

const SHORTEST_PASSPHRASE = 12;

/** Where the steps are shown with pictures. */
export const GUIDE_URL = "https://app.tracepass.eu/help?guide=registry-tool-setup";

const REQUIRED_ROLES = ["Register DPPs", "Read Activity Dashboard", "Read DPP Registrations"];

type NewKey = NonNullable<Settings["newKey"]>;

async function askUntil(
  ask: () => Promise<string>,
  isGood: (answer: string) => boolean,
  complain: () => void,
): Promise<string> {
  for (;;) {
    const answer = await ask();
    if (isGood(answer)) return answer;
    complain();
  }
}

async function choosePassphrase({ world: { terminal } }: Session): Promise<string> {
  terminal.say("Choose a passphrase. It protects the key file; keep it in your password manager.");
  for (;;) {
    const first = await askUntil(
      () => terminal.askSecret("Passphrase (what you type is not shown):"),
      (answer) => answer.length >= SHORTEST_PASSPHRASE,
      () => {
        terminal.say(`Use at least ${String(SHORTEST_PASSPHRASE)} characters.`);
      },
    );
    if (first === (await terminal.askSecret("The same passphrase again:"))) return first;
    terminal.say("The two are not the same. Try again.");
  }
}

// The passphrase of the key in use, checked, so both keys share one.
async function currentPassphrase(session: Session, keyFile: string): Promise<string> {
  const passphrase = await session.secret("passphrase");
  if (RegistryKey.open(await session.folder.readKey(keyFile), passphrase)) return passphrase;
  throw new SetupError("This passphrase does not open the Registry key in use.");
}

async function createKey(session: Session, settings: Settings): Promise<NewKey> {
  const { folder } = session;
  const passphrase = settings.activeKey
    ? await currentPassphrase(session, settings.activeKey.file)
    : await choosePassphrase(session);
  session.keepSecret("passphrase", passphrase);
  const pair = createKeyPair(passphrase);
  const newKey = { ...(await folder.saveKeyPair(pair)), keyId: pair.keyId };
  await folder.save({ ...settings, newKey });
  return newKey;
}

function explainWebsite(session: Session, settings: Settings, newKey: NewKey): void {
  const { terminal, endpoints } = session.world;
  const say = (line: string): void => {
    terminal.say(line);
  };
  say("");
  say(`Now add the key on the website of ${REGISTRY_NAME[session.environment]}:`);
  say(`  ${endpoints[session.environment].websiteUrl}`);
  if (settings.clientId) {
    say("  1. Open Organisation > Service Accounts and open your service account.");
    say("  2. Choose Create Credential.");
  } else {
    say("  1. Open Organisation > Service Accounts and choose Add Service Account.");
    say("  2. Alias: any name, for example TracePass registration tool.");
    say(`     Roles: ${REQUIRED_ROLES.join(", ")}. They cannot be changed later.`);
  }
  say("  3. Public Key: upload this file:");
  say(`     ${join(session.folder.path, newKey.publicFile)}`);
  say("  4. Key ID: leave the proposed value. It must be:");
  say(`     ${newKey.keyId}`);
  say("  5. Expiry date: the website proposes one year; two years is the most. Remember it.");
  if (!settings.clientId) say("  6. Choose Generate Service Account and copy the Client ID.");
  say(`The same steps with pictures: ${GUIDE_URL}`);
  say("");
}

function askExpiry({ world: { terminal, now } }: Session): Promise<string> {
  const today = now().toISOString().slice(0, 10);
  return askUntil(
    () => terminal.ask("The expiry date you chose (for example 2027-12-31):"),
    (answer) => z.iso.date().safeParse(answer).success && answer > today,
    () => {
      terminal.say("Type a date after today as year-month-day.");
    },
  );
}

async function saveSecretsIfWanted(session: Session): Promise<void> {
  const { terminal } = session.world;
  terminal.say("");
  terminal.say("To run on a schedule, the tool needs your API key and passphrase without asking.");
  terminal.say(`It can save them in ${session.folder.path}. Whoever can read that folder can then`);
  terminal.say(
    "register your approved passports. Say no to type them, or to provide them yourself.",
  );
  const answer = await terminal.ask("Save them there? (yes/no)");
  if (!/^y(es)?$/i.test(answer)) return;
  await session.folder.saveSecret("apiKey", await session.secret("apiKey"));
  await session.folder.saveSecret("passphrase", await session.secret("passphrase"));
  terminal.say("Saved.");
}

// The person adds the new key on the website; the tool tries it and only then starts using it.
async function finishKey(session: Session, settings: Settings, newKey: NewKey): Promise<void> {
  const { terminal } = session.world;
  explainWebsite(session, settings, newKey);
  const known = settings.clientId ?? "";
  const hint = known
    ? `press Enter to keep ${known}`
    : "you can also stop here and run the command again later";
  const typed = await askUntil(
    () => terminal.ask(`Client ID (${hint}):`),
    (answer) => (answer !== "" || known !== "") && !/\s/.test(answer),
    () => {
      terminal.say("Paste the Client ID the Registry shows for the service account.");
    },
  );
  const clientId = typed === "" ? known : typed;
  const expiresOn = await askExpiry(session);
  const registry = await session.registry(clientId, newKey.file);
  try {
    await registry.check();
  } catch (error) {
    if (!(error instanceof CallFailure)) throw error;
    throw new SetupError(
      `${error.message}\nNothing was changed. Run the same command again when it is fixed.`,
    );
  }
  const { file, keyId } = newKey;
  await session.folder.save({ clientId, activeKey: { file, keyId, expiresOn } });
  terminal.say(`Signed in to ${REGISTRY_NAME[session.environment]}. The key works.`);
}

function requirePerson(session: Session): void {
  if (session.world.terminal.isInteractive) return;
  throw new SetupError("This command asks questions. Run it yourself in a terminal.");
}

/**
 * Set the tool up. Stopping half-way is fine: the next start continues with the same key.
 * @param session the session
 */
export async function init(session: Session): Promise<void> {
  requirePerson(session);
  const { terminal } = session.world;
  const settings = await session.folder.load();
  if (settings.activeKey) {
    terminal.say(`The tool is already set up in ${session.folder.path}.`);
    terminal.say(`To replace its Registry key, use "new-key". To try it, use "check".`);
    return;
  }
  terminal.say(`Setting up for ${REGISTRY_NAME[session.environment]}, in ${session.folder.path}`);
  terminal.say("");
  terminal.say("Create an API key for this tool in TracePass: Developer > Create Key >");
  terminal.say("Only automatic registration in the EU DPP Registry.");
  await (await session.tracepass()).listOpen(session.environment);
  terminal.say("Signed in to TracePass.");
  terminal.say("");
  await finishKey(session, settings, settings.newKey ?? (await createKey(session, settings)));
  await saveSecretsIfWanted(session);
  terminal.say("");
  terminal.say(`Ready. Approve battery passports in TracePass, then use "run".`);
}

/**
 * Replace the Registry key while the old one still works.
 * @param session the session
 */
export async function newKey(session: Session): Promise<void> {
  requirePerson(session);
  const { terminal } = session.world;
  const settings = await session.folder.load();
  if (!settings.activeKey) throw new SetupError(`The tool is not set up yet. Use "init".`);
  await finishKey(session, settings, settings.newKey ?? (await createKey(session, settings)));
  terminal.say(`On the Registry website, revoke the old key: ${settings.activeKey.keyId}`);
  terminal.say(`Then delete its file: ${join(session.folder.path, settings.activeKey.file)}`);
}
