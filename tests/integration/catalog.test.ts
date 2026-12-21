import { readFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";
import { describe, it, expect } from "vitest";
import {
  parseCatalog,
  serializeCatalog,
  catalogItemId,
  type Catalog,
} from "../../src/catalog/index.js";
import { ModelValidationError } from "../../src/model/index.js";
import { catalogSchema } from "../../src/catalog/schema.js";
import { skill, plugin } from "../support/catalog-fixture.js";

const schema = JSON.parse(
  readFileSync(
    new URL("../../schemas/catalog-v1.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = new Ajv2020({ strict: true }).compile(schema);
const fixture = (name: string) =>
  readFileSync(
    new URL("../fixtures/catalog/" + name + ".yaml", import.meta.url),
    "utf8",
  );

const team = fixture("team");

const pins = fixture("pins");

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
});
