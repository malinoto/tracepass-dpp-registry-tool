import { describe, expect, it } from "vitest";
import { readArguments, UsageError } from "../src/cli/arguments.js";
import { REGISTRY_ENDPOINTS } from "../src/domain/registry-environment.js";

describe("the command line", () => {
  it("uses the test Registry unless told otherwise", () => {
    expect(readArguments(["run"])).toMatchObject({ command: "run", environment: "acceptance" });
    expect(readArguments(["run", "--environment", "production"])).toMatchObject({
      environment: "production",
    });
  });

  it("keeps the two Registries in separate folders", () => {
    const folderOf = (environment: string) => {
      const parsed = readArguments(["run", "--environment", environment]);
      return typeof parsed === "string" ? "" : parsed.folder;
    };
    expect(folderOf("acceptance")).not.toBe(folderOf("production"));
  });

  it("has no way to name a passport, a file or another address", () => {
    expect(() => readArguments(["run", "https://id.example.eu/x"])).toThrow(UsageError);
    for (const option of ["--url", "--upi", "--file", "--registry"]) {
      expect(() => readArguments(["run", option, "x"])).toThrow(UsageError);
    }
  });

  it.each([
    ["5m", 300_000],
    ["2h", 7_200_000],
  ])("--every %s", (text, everyMs) => {
    expect(readArguments(["run", "--every", text])).toMatchObject({ everyMs });
  });

  it.each(["1m", "25h", "15", "x", "0m"])("refuses --every %s", (text) => {
    expect(() => readArguments(["run", "--every", text])).toThrow(UsageError);
  });
});

const hostOf = (url: string): string => new URL(url).hostname;

describe("the Registry's addresses", () => {
  it("are the ones the Commission publishes, and never mix the two Registries", () => {
    for (const url of Object.values<string>({ ...REGISTRY_ENDPOINTS.acceptance })) {
      expect(hostOf(url)).toMatch(/\.acc\.product-passport\.ec\.europa\.eu$/);
    }
    for (const url of Object.values<string>({ ...REGISTRY_ENDPOINTS.production })) {
      expect(hostOf(url)).toMatch(/^[a-z]+\.product-passport\.ec\.europa\.eu$/);
    }
  });
});
