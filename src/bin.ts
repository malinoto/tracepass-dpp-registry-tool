#!/usr/bin/env node
import { main } from "./cli/main.js";
import { realWorld } from "./cli/session.js";
import { terminal } from "./cli/terminal.js";

process.exitCode = await main(process.argv.slice(2), realWorld(terminal));
