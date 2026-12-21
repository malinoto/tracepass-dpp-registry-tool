/**
 * Runs the README's schedule commands on this computer and checks that they do what it says:
 * one schedule however often they are pasted, the tool really starts, and the stop command
 * removes it and nothing else. For a throwaway computer (CI): it changes the user's schedule.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (!process.env.CI) throw new Error("This changes the schedule of the computer. Set CI=1.");

const WINDOWS = process.platform === "win32";
const LOG = join(homedir(), "dpp-registry-tool.log");
const OTHER_JOB = "0 5 1 1 * true";
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const section = readme.split("### Start it every 15 minutes")[1]?.split("\n### ")[0] ?? "";
const blocks = [
  ...section.matchAll(WINDOWS ? /```powershell\r?\n(.+)\r?\n```/g : /```sh\r?\n(.+)\r?\n```/g),
];
const [start, stop] = blocks.map((block) => block[1]);
if (!start || !stop || blocks.length !== 2) throw new Error("README: commands not found");

function shell(command, input) {
  const [program, ...args] = WINDOWS
    ? ["powershell.exe", "-NoProfile", "-Command", "-"]
    : ["bash", "-c", command];
  // PowerShell reads the command as typed text, as when a user pastes it.
  const result = spawnSync(program, args, {
    encoding: "utf8",
    input: WINDOWS ? `$ErrorActionPreference = "Stop"\n${command}\n` : input,
    timeout: 60_000,
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, out: `${result.stdout}${result.stderr}` };
}
function must(command, input) {
  const result = shell(command, input);
  if (!result.ok) throw new Error(`Failed: ${command}\n${result.out}`);
  return result.out;
}
function expect(what, isTrue, detail = "") {
  if (!isTrue) throw new Error(`Not so: ${what}\n${detail}`);
  console.log(`ok  ${what}`);
}
const schedules = () =>
  WINDOWS
    ? must('@(Get-ScheduledTask | Where-Object TaskName -eq "TracePass registration").Count').trim()
    : String(must("crontab -l").split("tracepass-dpp-registry-tool run >>").length - 1);

rmSync(LOG, { force: true });
if (!WINDOWS) must("crontab -", `${OTHER_JOB}\n`);
must(start);
must(start);
expect("pasted twice, there is one schedule", schedules() === "1", schedules());

// Not 15 minutes: Windows can start the task now, cron gets the same line for every minute.
if (WINDOWS) must('Start-ScheduledTask -TaskName "TracePass registration"');
else must("crontab -l | sed 's#^[*]/15#*#' | crontab -");
let log = "";
for (let second = 0; second < 150 && !log.includes("init"); second += 1) {
  await sleep(1000);
  if (existsSync(LOG)) log = readFileSync(LOG, "utf8");
}
const state = WINDOWS
  ? shell('Get-ScheduledTaskInfo -TaskName "TracePass registration" | Out-String').out
  : shell("crontab -l").out;
expect("the schedule starts the tool, and its output is in the log", log.includes("init"), state);

must(stop);
expect("the stop command removes it", schedules() === "0", schedules());
if (!WINDOWS)
  expect("another job is untouched", must("crontab -l").trim() === OTHER_JOB, must("crontab -l"));
