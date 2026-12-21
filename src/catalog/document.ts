import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  parseDocument,
  Document,
  visit,
} from "yaml";
import { ModelValidationError } from "../model/validation.js";
import { deepFreeze } from "../model/json.js";
import { compareText } from "../model/order.js";
import { catalogSchema, type Catalog, type CatalogItem } from "./schema.js";
export type { Catalog, CatalogItem } from "./schema.js";

const maxBytes = 1024 * 1024;

function fail(message: string, path: (number | string)[] = []): never {
  throw new ModelValidationError([{ path, message }]);
}

/** Logical source key for Catalog matching. Not proof of installed ownership. */
export function catalogItemId(item: CatalogItem): string {
  return JSON.stringify([
    item.kind,
    item.source.repository.toLowerCase(),
    item.kind === "skill"
      ? (item.source.directory ?? "")
      : (item.source.marketplace ?? ""),
    item.name,
  ]);
}

function normalize(value: unknown): Catalog {
  const result = catalogSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    // Never reflect unknown keys, invalid values or source snippets in diagnostics.
    const path = issue.path.filter(
      (x): x is number | string => typeof x !== "symbol",
    );
    if (issue.code === "unrecognized_keys") fail("unknown Catalog field", path);
    if (issue.code === "custom") fail(issue.message, path);
    if (path.includes("revision"))
      fail("expected an exact version or a full 40-digit commit", path);
    if (path.includes("targets"))
      fail(
        "expected nonempty unique target lists, with universal only for Skills",
        path,
      );
    const reasons: Record<string, string> = {
      schemaVersion: "expected schema version 1",
      items: "expected 1 to 1000 Catalog items",
      kind: "expected skill or plugin",
      repository: "expected a GitHub owner/repository identifier",
      directory: "expected a safe relative Skill directory",
      name: "expected a portable item name",
      marketplace: "expected a marketplace identifier",
      source: "expected a repository source",
    };
    fail(reasons[String(path.at(-1))] ?? "expected a Catalog object", path);
  }
  const catalog = result.data;
  const ids = new Set<string>();
  for (const [i, item] of catalog.items.entries()) {
    const id = catalogItemId(item);
    if (ids.has(id)) fail("duplicate Catalog item", ["items", i]);
    ids.add(id);
    item.source.repository = item.source.repository.toLowerCase();
    if (item.revision && "commit" in item.revision)
      item.revision.commit = item.revision.commit.toLowerCase();
    for (const list of Object.values(item.targets)) list?.sort(compareText);
  }
  catalog.items.sort((a, b) => compareText(catalogItemId(a), catalogItemId(b)));
  return deepFreeze(catalog);
}

function checkSize(text: string) {
  if (Buffer.byteLength(text) > maxBytes)
    fail("Catalog exceeds the byte limit");
}

function checkStructure(doc: Document) {
  let nodes = 0;
  visit(doc, (_key, node, path) => {
    if (++nodes > 50000 || path.length > 16)
      fail("Catalog exceeds structural limits");
    if (isAlias(node) || (isNode(node) && (node.anchor || node.tag)))
      fail("YAML tags, anchors and aliases are unsupported");
    // Check keys in a single pass before conversion, including on wide maps.
    if (isMap(node)) {
      const keys = new Set<string>();
      for (const pair of node.items) {
        const field = pair.key;
        if (
          !isScalar(field) ||
          typeof field.value !== "string" ||
          field.value === "<<"
        )
          fail("expected a string field name without merge keys");
        if (keys.has(field.value))
          fail(
            "duplicate Catalog field at offset " +
              String(field.range?.[0] ?? 0),
          );
        keys.add(field.value);
      }
    }
  });
}

export function parseCatalog(text: string): Catalog {
  checkSize(text);
  let value: unknown;
  try {
    const doc = parseDocument(text, {
      schema: "core",
      uniqueKeys: false,
      prettyErrors: false,
      logLevel: "error",
    });
    const error = doc.errors[0] ?? doc.warnings[0];
    if (error) fail("invalid Catalog YAML at offset " + String(error.pos[0]));
    if (
      doc.directives.yaml.explicit ||
      Object.keys(doc.directives.tags).length > 1
    )
      fail("YAML directives are unsupported");
    checkStructure(doc);
    value = doc.toJS({ maxAliasCount: 0 });
  } catch (e) {
    if (e instanceof ModelValidationError) throw e;
    fail("invalid Catalog YAML");
  }
  const catalog = normalize(value);
  // A compact flow-style input can grow beyond the byte limit on export.
  encode(catalog);
  return catalog;
}

export function serializeCatalog(catalog: Catalog): string {
  return encode(normalize(catalog));
}

function encode(catalog: Catalog): string {
  const doc = new Document(catalog);
  checkStructure(doc);
  const text = doc.toString({ lineWidth: 0, indent: 2 });
  checkSize(text);
  return text;
}
