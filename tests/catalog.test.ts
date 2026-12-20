import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";
import { describe, it, expect } from "vitest";
import {
  parseCatalog,
  serializeCatalog,
  catalogItemId,
  ModelValidationError,
  type Catalog,
} from "../src/index.js";
import { catalogSchema } from "../src/catalog/schema.js";

const fixture = (name: string) =>
  readFileSync(
    new URL("./fixtures/catalog/" + name + ".yaml", import.meta.url),
    "utf8",
  );
const team = fixture("team");
const pins = fixture("pins");
const schema = JSON.parse(
  readFileSync(
    new URL("../schemas/catalog-v1.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = new Ajv2020({ strict: true }).compile(schema);
const skill = {
  kind: "skill",
  name: "lint",
  source: { repository: "example/engineering", directory: "skills/lint" },
  targets: { project: ["claude-code", "universal"] },
} as const;
const plugin = {
  kind: "plugin",
  name: "review",
  source: { repository: "example/review", marketplace: "team-tools" },
  targets: { user: ["antigravity", "claude-code", "codex"] },
} as const;

describe("Catalog v1", () => {
  it("keeps the published structural schema in sync with the document model", () => {
    expect(schema).toEqual(z.toJSONSchema(catalogSchema, { reused: "ref" }));
  });
  it("round-trips the approved selection without expanding universal or storing state", () => {
    const catalog = parseCatalog(team);
    expect(catalog).toEqual({ schemaVersion: 1, items: [plugin, skill] });
    const output = serializeCatalog(catalog);
    expect(validate(catalog)).toBe(true);
    expect(parseCatalog(output)).toEqual(catalog);
    expect(
      serializeCatalog(
        parseCatalog(
          "# sample\n" + team.replace("example/review", "ExAmPlE/Review"),
        ),
      ),
    ).toEqual(output);
    expect(
      serializeCatalog({
        schemaVersion: 1,
        items: [...catalog.items].reverse(),
      }),
    ).toEqual(output);
    expect(Object.isFrozen(catalog.items[1]?.targets.project)).toBe(true);
  });
  it("keeps source identity independent of revisions and assignments", () => {
    const original = parseCatalog(team);
    const pinned = parseCatalog(pins);
    expect(pinned.items.map(catalogItemId)).toEqual(
      original.items.map(catalogItemId),
    );
    expect(pinned.items[1]?.targets).toEqual({
      project: ["claude-code", "universal"],
      user: ["claude-code"],
    });
    expect(validate(pinned)).toBe(true);
    expect(parseCatalog(serializeCatalog(pinned))).toEqual(pinned);
    const changed = parseCatalog(team.replace("skills/lint", "tools/lint"));
    expect(catalogItemId(changed.items[1]!)).not.toEqual(
      catalogItemId(original.items[1]!),
    );
    expect(() =>
      serializeCatalog({
        schemaVersion: 1,
        items: [...original.items, ...pinned.items],
      }),
    ).toThrow(/duplicate Catalog item/);
  });
  it("preserves safe unknown target names for import eligibility checks", () => {
    expect(
      parseCatalog(team.replace("universal", "other-agent")).items[1]?.targets
        .project,
    ).toContain("other-agent");
  });
  it.each([
    {
      ...skill,
      source: { repository: "https://token@example.com/example/engineering" },
    },
    { ...skill, source: { ...skill.source, token: "secret" } },
    { ...skill, enabled: true },
    { ...skill, content: "code" },
    { ...skill, run: "command" },
    { ...skill, name: "--all" },
    { ...skill, name: "lint;whoami" },
    { ...skill, targets: {} },
    { ...skill, targets: { user: [] } },
    { ...skill, targets: { user: ["codex", "codex"] } },
    { ...skill, targets: { user: ["$(whoami)"] } },
    { ...skill, targets: { global: ["codex"] } },
    { ...plugin, targets: { project: ["universal"] } },
    { ...plugin, source: { ...plugin.source, marketplace: "foo@bar" } },
    { ...plugin, revision: { version: "latest" } },
    { ...plugin, revision: { commit: "deadbeef" } },
    { ...plugin, revision: { commit: "a".repeat(40), version: "1.0.2" } },
  ])(
    "rejects an invalid item on both surfaces and in the published schema (%#)",
    (item) => {
      const doc = { schemaVersion: 1, items: [item] };
      expect(validate(doc)).toBe(false);
      expect(() => parseCatalog(JSON.stringify(doc))).toThrow(
        ModelValidationError,
      );
      expect(() => serializeCatalog(doc as unknown as Catalog)).toThrow(
        ModelValidationError,
      );
    },
  );
  it.each([
    ".",
    "..",
    "../x",
    "a//b",
    "a/../b",
    "/etc/passwd",
    "C:/tmp",
    "a%2fb",
    "foo\\bar",
    "x/.git/hooks",
    "CON",
    "aux/name",
    "tmp/NUL.txt",
    "x.",
    "dir/lpt2",
    "tmp/.",
    "--agent",
    "~/.agents",
  ])("rejects unsafe relative directory %s", (directory) => {
    const doc = {
      schemaVersion: 1,
      items: [{ ...skill, source: { ...skill.source, directory } }],
    };
    expect(validate(doc)).toBe(false);
    expect(() => parseCatalog(JSON.stringify(doc))).toThrow(
      /items.0.source.directory: expected a safe relative/,
    );
  });
  it.each([
    "",
    "schemaVersion: 2\nitems: []",
    "items: [",
    team + "---\n" + team,
    team.replace("name: lint", "name: a\n    name: b"),
    team.replace("lint", "&name lint"),
    team.replace("lint", "!unknown lint"),
    team.replace("lint", "!!str lint"),
    team.replace("lint", "*alias"),
    team.replace("    name: lint", "    <<: {name: lint}"),
    team.replace("name: lint", "1: lint"),
    team.replace("name: lint", "[other]: lint"),
    "%YAML 1.1\n---\n" + team,
  ])("rejects malformed or ambiguous YAML (%#)", (body) => {
    expect(() => parseCatalog(body)).toThrow(ModelValidationError);
  });
  it("keeps diagnostics local to the field and redacts untrusted data", () => {
    for (const body of [
      team.replace("example/review", "https://secret@example.com/foo"),
      team.replace("name: review", "secret: value"),
      "items: [secret",
    ]) {
      try {
        parseCatalog(body);
        expect.fail("expected validation failure");
      } catch (e) {
        expect(e).toBeInstanceOf(ModelValidationError);
        expect(String(e)).not.toContain("secret");
        expect(JSON.stringify(e)).not.toContain("secret");
      }
    }
    expect(() =>
      parseCatalog(
        team.replace("example/review", "https://secret@example.com/foo"),
      ),
    ).toThrow(/items.1.source.repository: expected a GitHub/);
  });
  it("bounds input size, nesting and canonical expansion", () => {
    expect(() => parseCatalog("#" + "x".repeat(1024 * 1024))).toThrow(
      /byte limit/,
    );
    expect(() => parseCatalog("[".repeat(30) + "]".repeat(30))).toThrow(
      /structural limits/,
    );
    const items = Array.from({ length: 350 }, (_, i) => ({
      ...skill,
      name: "skill" + i,
      targets: { user: Array.from({ length: 128 }, (_, j) => "agent" + j) },
    }));
    const large = { schemaVersion: 1 as const, items };
    expect(() => serializeCatalog(large)).toThrow(/structural limits/);
    expect(() => parseCatalog(JSON.stringify(large))).toThrow(
      /structural limits/,
    );
  });
});
