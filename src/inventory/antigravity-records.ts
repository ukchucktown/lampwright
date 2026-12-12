import { parseTree, type ParseError } from "jsonc-parser";
import { z } from "zod";
import { hasDuplicateKeys } from "./evidence.js";

export const pluginName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
export const configSchema = z.looseObject({
  plugins: z
    .record(z.string(), z.looseObject({ enabled: z.boolean().optional() }))
    .optional(),
});

// agy rewrites this file through its own schema. Unknown fields would be lost.
export const importsSchema = z
  .strictObject({
    imports: z
      .array(
        z.strictObject({
          name: pluginName,
          source: z.string().min(1),
          importedAt: z.iso.datetime({ offset: true }),
          components: z.array(z.string()),
        }),
      )
      .nullable()
      .optional(),
  })
  .refine(
    ({ imports }) =>
      new Set(imports?.map((record) => record.name.toLowerCase())).size ===
      (imports?.length ?? 0),
  );

export function parseRecord<T>(text: string, schema: z.ZodType<T>): T | null {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true });
  if (!root || errors.length || hasDuplicateKeys(root)) return null;
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
