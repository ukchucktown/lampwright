import { describe, it, expect } from "vitest";
import { parseCatalog, serializeCatalog } from "../../src/catalog/index.js";
import { ModelValidationError } from "../../src/model/index.js";

import { skill } from "../support/catalog-fixture.js";

const team = `schemaVersion: 1
items:
  - kind: skill
    name: lint
    source: {repository: example/engineering}
    targets: {project: [universal]}
  - kind: plugin
    name: review
    source: {repository: example/review}
    targets: {user: [codex]}
`;

describe("Catalog v1", () => {
  it("preserves safe unknown target names for import eligibility checks", () => {
    expect(
      parseCatalog(team.replace("universal", "other-agent")).items[1]?.targets
        .project,
    ).toContain("other-agent");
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
