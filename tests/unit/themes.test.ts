import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  builtInTuiThemes,
  createTuiTheme,
  nightfallThemeDefinition,
  parseTuiStyle,
  styleTui,
  terminalThemeDefinition,
  TUI_STYLE_ROLES,
  type TuiColorMode,
} from "../../src/tui/index.js";
import {
  lampwrightConfigDirectory,
  parseThemeDocument,
} from "../../src/preferences/index.js";
import { parseTuiLaunch } from "../../src/cli.js";

const escape = String.fromCharCode(27);

function codes(
  style: string,
  mode: TuiColorMode,
  role: (typeof TUI_STYLE_ROLES)[number] = "title",
): string {
  const parsed = parseTuiStyle(style);
  if (!parsed.ok) throw new Error(parsed.reason);
  const theme = createTuiTheme(
    {
      name: "fixture",
      styles: { ...terminalThemeDefinition.styles, [role]: parsed.style },
    },
    mode,
  );
  return styleTui(theme, role, "x")
    .replace(`${escape}[`, "")
    .replace(`mx${escape}[0m`, "");
}

describe("theme style strings", () => {
  it.each([
    ["bright-red", { foreground: "bright-red" }],
    ["#82D6D6 bold", { foreground: "#82d6d6", bold: true }],
    ["200", { foreground: "200" }],
    ["default reverse", { foreground: "default", reverse: true }],
    ["dim", { dim: true }],
    ["on blue", { background: "blue" }],
    [
      "white on #484e5b bold italic underline",
      {
        foreground: "white",
        background: "#484e5b",
        bold: true,
        italic: true,
        underline: true,
      },
    ],
    ["", {}],
  ])("parses %j", (value, style) => {
    expect(parseTuiStyle(value)).toEqual({ ok: true, style });
  });

  it.each([
    ["blurple", "not a color or an attribute"],
    ["#12345", "not a color or an attribute"],
    ["256", "not a color or an attribute"],
    ["red green", "more than one foreground color"],
    ["red on", "needs a background color"],
    ["red on bold", "needs a background color"],
    ["on red on blue", "more than one background color"],
    ["bold bold", "appears more than once"],
  ])("rejects %j", (value, reason) => {
    const parsed = parseTuiStyle(value);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.reason).toContain(reason);
  });
});

describe("theme color output", () => {
  it("keeps palette colors on the palette of the terminal in every mode", () => {
    for (const mode of ["truecolor", "ansi256", "ansi16"] as const) {
      expect(codes("red", mode)).toBe("31");
      expect(codes("bright-blue on yellow", mode)).toBe("94;43");
      expect(codes("default on default", mode)).toBe("39;49");
      expect(codes("bold dim italic underline reverse", mode)).toBe(
        "1;2;3;4;7",
      );
    }
    expect(codes("200", "truecolor")).toBe("38;5;200");
    expect(codes("200", "ansi256")).toBe("38;5;200");
    expect(codes("200", "ansi16")).toMatch(/^(?:3[0-7]|9[0-7])$/u);
  });

  it("sends a hexadecimal color at the capability of the terminal", () => {
    expect(codes("#82d6d6", "truecolor")).toBe("38;2;130;214;214");
    expect(codes("#82d6d6", "ansi256")).toMatch(/^38;5;\d+$/u);
    expect(codes("#82d6d6", "ansi16")).toMatch(/^(?:3[0-7]|9[0-7])$/u);
    expect(codes("on #484e5b", "truecolor")).toBe("48;2;72;78;91");
  });

  it("emits no 24-bit and no 256-color code for the terminal theme", () => {
    const theme = createTuiTheme(terminalThemeDefinition, "truecolor");
    for (const role of TUI_STYLE_ROLES) {
      const styled = styleTui(theme, role, "x");
      expect(styled).not.toContain("38;2;");
      expect(styled).not.toContain("48;2;");
      expect(styled).not.toContain("38;5;");
      expect(styled).not.toContain("48;5;");
      expect(styled).toContain(`${escape}[`);
    }
  });

  it("lists the terminal theme first and keeps Nightfall as a built-in", () => {
    expect(builtInTuiThemes.map((theme) => theme.name)).toEqual([
      "terminal",
      "nightfall",
    ]);
    expect(
      styleTui(
        createTuiTheme(nightfallThemeDefinition, "truecolor"),
        "title",
        "x",
      ),
    ).toContain("38;2;130;214;214");
    expect(
      styleTui(createTuiTheme(nightfallThemeDefinition, "none"), "title", "x"),
    ).toBe("x");
  });
});

describe("theme files", () => {
  it("reads one line for each role and takes the other roles from the base", () => {
    const parsed = parseThemeDocument(
      [
        "# my theme",
        'name = "ocean"',
        'extends = "nightfall"',
        "",
        "[styles]",
        'title = "#3399ff bold"',
        'focus = "white on 24 bold"',
        'muted = "dim"',
      ].join("\n"),
      "file-name",
    );
    expect(parsed).toMatchObject({ ok: true, name: "ocean" });
    if (!parsed.ok) return;
    expect(parsed.theme.styles.title).toEqual({
      foreground: "#3399ff",
      bold: true,
    });
    expect(parsed.theme.styles.focus).toEqual({
      foreground: "white",
      background: "24",
      bold: true,
    });
    expect(parsed.theme.styles.error).toEqual(
      nightfallThemeDefinition.styles.error,
    );
  });

  it("names a theme after its file and extends the terminal theme by default", () => {
    const parsed = parseThemeDocument('[styles]\nerror = "magenta"\n', "mine");
    expect(parsed).toMatchObject({ ok: true, name: "mine" });
    if (!parsed.ok) return;
    expect(parsed.theme.styles.error).toEqual({ foreground: "magenta" });
    expect(parsed.theme.styles.title).toEqual(
      terminalThemeDefinition.styles.title,
    );
  });

  it.each([
    ["[styles\n", "not valid TOML"],
    ['name = "bad name"\n', "the name must use"],
    ['colors = "x"\n', '"colors" is not a theme setting'],
    ['extends = "solarized"\n', "extends must name a built-in theme"],
    ['styles = "x"\n', "styles must be a table"],
    ['[styles]\nheading = "red"\n', '"heading" is not a style role'],
    ["[styles]\ntitle = 3\n", 'the style of "title" must be a string'],
    ['[styles]\ntitle = "blurple"\n', 'title: "blurple" is not a color'],
  ])("reports the reason for %j", (text, reason) => {
    const parsed = parseThemeDocument(text, "fixture");
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.reason).toContain(reason);
  });
});

describe("theme preferences", () => {
  it("resolves the configuration directory for each platform", () => {
    const home = join("/", "home", "user");
    expect(
      lampwrightConfigDirectory({
        homeDirectory: home,
        platform: "linux",
        environment: {},
      }),
    ).toBe(join(home, ".config", "lampwright"));
    expect(
      lampwrightConfigDirectory({
        homeDirectory: home,
        platform: "darwin",
        environment: { XDG_CONFIG_HOME: join("/", "xdg") },
      }),
    ).toBe(join("/", "xdg", "lampwright"));
    expect(
      lampwrightConfigDirectory({
        homeDirectory: home,
        platform: "win32",
        environment: { APPDATA: join("/", "appdata") },
      }),
    ).toBe(join("/", "appdata", "lampwright"));
    expect(
      lampwrightConfigDirectory({
        homeDirectory: home,
        platform: "linux",
        environment: { APPDATA: join("/", "appdata"), XDG_CONFIG_HOME: " " },
      }),
    ).toBe(join(home, ".config", "lampwright"));
  });
});

describe("start theme selection", () => {
  it("opens the terminal UI for no arguments or one theme option", () => {
    expect(parseTuiLaunch([])).toEqual({ theme: null });
    expect(parseTuiLaunch(["--theme", "ocean"])).toEqual({ theme: "ocean" });
    expect(parseTuiLaunch(["--theme=ocean"])).toEqual({ theme: "ocean" });
    expect(parseTuiLaunch(["--theme"])).toBeNull();
    expect(parseTuiLaunch(["--theme="])).toBeNull();
    expect(parseTuiLaunch(["scan"])).toBeNull();
    expect(parseTuiLaunch(["scan", "--theme", "ocean"])).toBeNull();
  });
});
