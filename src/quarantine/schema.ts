import { deepFreeze } from "../model/json.js";
import { isAbsolute } from "node:path";

import { z } from "zod";

import type {
  QuarantineEntry,
  QuarantineRequest,
  QuarantineSelection,
  RestoreResolution,
} from "./types.js";
import { QuarantineError } from "./types.js";

import {
  nonEmptyString as nonBlankString,
  timestamp,
  sha256DigestSchema as sha256Digest,
  ownershipSchema as ownership,
  removalTargetSchema as removalTarget,
  artifactTypeSchema as artifactType,
  sourceReferenceSchema,
  pluginReferenceSchema,
  managerReferenceSchema,
} from "../model/schemas.js";
const absolutePath = nonBlankString.refine(isAbsolute, "must be absolute");
const entryId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, "invalid quarantine entry id");

const artifactLocation = z.strictObject({
  path: absolutePath,
  canonicalPath: absolutePath.nullable(),
  artifactType,
});

const provenanceSubject = z
  .strictObject({
    installationIds: z.array(nonBlankString),
    ownership,
    adapterId: nonBlankString.nullable(),
    source: sourceReferenceSchema.nullable(),
    plugin: pluginReferenceSchema.nullable(),
    manager: managerReferenceSchema.nullable(),
  })
  .superRefine((value, context) => {
    if (new Set(value.installationIds).size !== value.installationIds.length) {
      context.addIssue({
        code: "custom",
        path: ["installationIds"],
        message: "affected installation ids must be unique",
      });
    }
    if (
      value.ownership.kind === "manager" &&
      value.manager?.id !== value.ownership.managerId
    ) {
      context.addIssue({
        code: "custom",
        path: ["manager"],
        message: "manager provenance must match ownership",
      });
    }
    if (value.ownership.kind !== "manager" && value.manager !== null) {
      context.addIssue({
        code: "custom",
        path: ["manager"],
        message: "manager provenance requires manager ownership",
      });
    }
    if (
      value.ownership.kind === "plugin" &&
      value.plugin?.id !== value.ownership.pluginId
    ) {
      context.addIssue({
        code: "custom",
        path: ["plugin"],
        message: "plugin provenance must match ownership",
      });
    }
    if (value.ownership.kind !== "plugin" && value.plugin !== null) {
      context.addIssue({
        code: "custom",
        path: ["plugin"],
        message: "plugin provenance requires plugin ownership",
      });
    }
  });

const provenance = z
  .strictObject({
    actionId: nonBlankString,
    targets: z.array(removalTarget).min(1),
    affectedInstallationIds: z.array(nonBlankString),
    subjects: z.array(provenanceSubject).min(1),
    operation: z
      .strictObject({
        id: nonBlankString,
        displayNames: z.array(nonBlankString).min(1),
      })
      .optional(),
  })
  .superRefine((value, context) => {
    if (
      new Set(value.affectedInstallationIds).size !==
      value.affectedInstallationIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["affectedInstallationIds"],
        message: "affected installation ids must be unique",
      });
    }
    const subjectInstallationIds = value.subjects.flatMap(
      (subject) => subject.installationIds,
    );
    if (
      new Set(subjectInstallationIds).size !== subjectInstallationIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["subjects"],
        message: "an installation may have only one provenance subject",
      });
    }
    if (
      [...new Set(subjectInstallationIds)].sort().join("\0") !==
      [...new Set(value.affectedInstallationIds)].sort().join("\0")
    ) {
      context.addIssue({
        code: "custom",
        path: ["subjects"],
        message: "provenance subjects must cover affected installations",
      });
    }
  });

const requestBase = {
  location: artifactLocation,
  provenance,
};

const requestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...requestBase,
    kind: z.literal("displaced-artifact"),
  }),
  z.strictObject({
    ...requestBase,
    kind: z.literal("record-cleanup-preimage"),
    location: artifactLocation.refine(
      (value) => value.artifactType.kind === "file",
      "record cleanup preimage must be a file",
    ),
    expectedPreimageHash: sha256Digest,
    expectedPostimageHash: sha256Digest,
  }),
]);

const restoration = z.strictObject({
  mode: z.number().int().nonnegative().nullable(),
  modifiedAt: timestamp.nullable(),
});

const entryBase = {
  schemaVersion: z.literal(1),
  id: entryId,
  createdAt: timestamp,
  expiresAt: timestamp,
  originalLocation: artifactLocation,
  integrity: sha256Digest,
  provenance,
  restoration,
};

const entrySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...entryBase,
    kind: z.literal("displaced-artifact"),
    removedAt: timestamp,
  }),
  z.strictObject({
    ...entryBase,
    kind: z.literal("record-cleanup-preimage"),
    capturedAt: timestamp,
    expectedPreimageHash: sha256Digest,
    expectedPostimageHash: sha256Digest,
  }),
]);

const resolutionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("alternate-destination"),
    path: absolutePath,
  }),
  z.strictObject({ kind: z.literal("replace-record-postimage") }),
]);

const selectionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("entries"), entryIds: z.array(entryId) }),
  z.strictObject({ kind: z.literal("expired") }),
]);

export function parseQuarantineRequest(input: unknown): QuarantineRequest {
  return parse(requestSchema, input, "invalid-request") as QuarantineRequest;
}

export function parseQuarantineEntry(input: unknown): QuarantineEntry {
  const entry = parse(entrySchema, input, "invalid-entry") as QuarantineEntry;
  if (Date.parse(entry.expiresAt) <= Date.parse(entry.createdAt)) {
    throw new QuarantineError(
      "invalid-entry",
      "quarantine entry expiry must follow creation",
    );
  }
  if (
    entry.kind === "record-cleanup-preimage" &&
    entry.integrity.digest.toLowerCase() !==
      entry.expectedPreimageHash.digest.toLowerCase()
  ) {
    throw new QuarantineError(
      "invalid-entry",
      "record preimage integrity must match its expected preimage hash",
    );
  }
  return deepFreeze(entry);
}

export function parseRestoreResolution(input: unknown): RestoreResolution {
  return parse(resolutionSchema, input, "invalid-request") as RestoreResolution;
}

export function parseQuarantineSelection(input: unknown): QuarantineSelection {
  return parse(
    selectionSchema,
    input,
    "invalid-request",
  ) as QuarantineSelection;
}

function parse(
  schema: z.ZodType,
  input: unknown,
  code: "invalid-entry" | "invalid-request",
): unknown {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  throw new QuarantineError(
    code,
    result.error.issues
      .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
      .join("; "),
  );
}
