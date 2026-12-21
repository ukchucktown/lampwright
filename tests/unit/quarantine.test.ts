import { dirname, posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultLocalStateRoot } from "../../src/state/index.js";
import { syncRegularFile } from "../../src/quarantine/filesystem.js";
import { junctionTargetForCreation } from "../../src/quarantine/integrity.js";
import { parseWindowsReparseKind } from "../../src/filesystem/windows-reparse.js";

it("opens regular files with write access before syncing for Windows", async () => {
  let openedWith: "r" | "r+" | undefined;
  let synced = false;
  let closed = false;

  await syncRegularFile("C:\\state\\manifest.json", async (_path, flags) => {
    openedWith = flags;
    if (flags === "r") {
      throw Object.assign(new Error("operation not permitted, fsync"), {
        code: "EPERM",
      });
    }
    return {
      async sync() {
        synced = true;
      },
      async close() {
        closed = true;
      },
    };
  });

  expect(openedWith).toBe("r+");
  expect(synced).toBe(true);
  expect(closed).toBe(true);
});

it("removes Windows namespaces before asking Node to create a junction", () => {
  expect(junctionTargetForCreation("\\\\?\\C:\\skills\\target")).toBe(
    "C:\\skills\\target",
  );
  expect(junctionTargetForCreation("\\\\?\\UNC\\server\\share\\target")).toBe(
    "\\\\server\\share\\target",
  );
  expect(junctionTargetForCreation("\\??\\C:\\skills\\target")).toBe(
    "C:\\skills\\target",
  );
  expect(junctionTargetForCreation("\\??\\UNC\\server\\share\\target")).toBe(
    "\\\\server\\share\\target",
  );
  expect(junctionTargetForCreation("C:\\skills\\target")).toBe(
    "C:\\skills\\target",
  );
  expect(junctionTargetForCreation("\\\\?\\Volume{guid}\\skills\\target")).toBe(
    "\\\\?\\Volume{guid}\\skills\\target",
  );
  expect(junctionTargetForCreation("\\??\\Volume{guid}\\skills\\target")).toBe(
    "\\\\?\\Volume{guid}\\skills\\target",
  );
});

it("classifies Windows links from their reparse tags", () => {
  expect(parseWindowsReparseKind("Reparse Tag Value : 0xA0000003")).toBe(
    "junction",
  );
  expect(parseWindowsReparseKind("Reparse Tag Value : 0xA000000C")).toBe(
    "symbolic-link",
  );
  expect(parseWindowsReparseKind("unrecognized output")).toBeNull();
  expect(
    parseWindowsReparseKind(
      [
        "Reparse Tag Value : 0xA000000C",
        "Print Name: C:\\skills\\0xA0000003",
      ].join("\n"),
    ),
  ).toBe("symbolic-link");
  expect(
    parseWindowsReparseKind("Print Name: C:\\skills\\0xA0000003"),
  ).toBeNull();
});

describe("defaultLocalStateRoot", () => {
  it("uses the same XDG state convention on Linux and macOS", () => {
    expect(
      defaultLocalStateRoot({
        platform: "linux",
        homeDirectory: "/home/tester",
        variables: { XDG_STATE_HOME: "/state" },
      }),
    ).toBe(posix.join("/state", "lampwright"));
    expect(
      defaultLocalStateRoot({
        platform: "darwin",
        homeDirectory: "/Users/tester",
        variables: { XDG_STATE_HOME: "/state" },
      }),
    ).toBe(posix.join("/state", "lampwright"));
    expect(
      defaultLocalStateRoot({
        platform: "linux",
        homeDirectory: "/home/tester",
        variables: {},
      }),
    ).toBe(posix.join("/home/tester", ".local", "state", "lampwright"));
    expect(
      defaultLocalStateRoot({
        platform: "darwin",
        homeDirectory: "/Users/tester",
        variables: {},
      }),
    ).toBe(posix.join("/Users/tester", ".local", "state", "lampwright"));
  });

  it("uses Windows state-directory precedence and the Lampwright name", () => {
    expect(
      defaultLocalStateRoot({
        platform: "win32",
        homeDirectory: "C:\\Users\\tester",
        variables: {
          LOCALAPPDATA: "C:\\State",
          APPDATA: "C:\\Roaming",
        },
      }),
    ).toBe(win32.join("C:\\State", "lampwright"));
    expect(
      defaultLocalStateRoot({
        platform: "win32",
        homeDirectory: "C:\\Users\\tester",
        variables: { APPDATA: "C:\\Roaming" },
      }),
    ).toBe(win32.join("C:\\Roaming", "lampwright"));
    expect(
      defaultLocalStateRoot({
        platform: "win32",
        homeDirectory: "C:\\Users\\tester",
        variables: {},
      }),
    ).toBe(win32.join("C:\\Users\\tester", "AppData", "Local", "lampwright"));
  });

  it("uses an explicit absolute override", () => {
    expect(
      defaultLocalStateRoot({
        platform: process.platform,
        homeDirectory: dirname(process.cwd()),
        variables: {},
        override: process.cwd(),
      }),
    ).toBe(process.cwd());
  });
});
