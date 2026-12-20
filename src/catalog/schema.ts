import { z } from "zod";
import { exactPackageVersion } from "../model/schemas.js";

// Catalog sources are GitHub identifiers, never URLs, selectors or shell text.
// Expand just the reserved words since JSON Schema patterns have no flags.
const reserved = ["con", "prn", "aux", "nul", "com[1-9]", "lpt[1-9]"]
  .join("|")
  .replace(/[a-z]/g, (c) => "[" + c + c.toUpperCase() + "]");
const identifier =
  "(?!(?:" + reserved + ")([./]|$))[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?<![.])";
const name = z
  .string()
  .max(128)
  .regex(new RegExp("^" + identifier + "$"));
const repository = z
  .string()
  .max(140)
  .regex(
    new RegExp(
      "^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/(?!.*[.][gG][iI][tT]$)" +
        identifier +
        "$",
    ),
  );
const segment = "(?![.][gG][iI][tT](/|$))[.]?" + identifier;
const directory = z
  .string()
  .max(512)
  .regex(new RegExp("^" + segment + "(?:/" + segment + ")*$"));

const revision = z
  .union([
    z.strictObject({ version: exactPackageVersion }),
    z.strictObject({ commit: z.string().regex(/^[a-fA-F0-9]{40}$/) }),
  ])
  .optional();

function targets(agent: z.ZodString) {
  const list = z
    .array(agent)
    .min(1)
    .max(128)
    .refine(
      (values) => new Set(values).size === values.length,
      "duplicate target",
    )
    .meta({ uniqueItems: true });
  return z
    .strictObject({ user: list.optional(), project: list.optional() })
    .refine((value) => Boolean(value.user || value.project), "empty targets")
    .meta({ minProperties: 1 });
}

const agent = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/);
const pluginAgent = z
  .string()
  .max(64)
  .regex(/^(?!universal$)[a-z][a-z0-9-]*$/);
const item = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("skill"),
    name,
    source: z.strictObject({ repository, directory: directory.optional() }),
    revision,
    targets: targets(agent),
  }),
  z.strictObject({
    kind: z.literal("plugin"),
    name,
    source: z.strictObject({ repository, marketplace: name.optional() }),
    revision,
    targets: targets(pluginAgent),
  }),
]);

export const catalogSchema = z.strictObject({
  schemaVersion: z.literal(1),
  items: z.array(item).min(1).max(1000),
});
export type Catalog = z.infer<typeof catalogSchema>;
export type CatalogItem = Catalog["items"][number];
