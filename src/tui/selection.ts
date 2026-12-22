import type { TuiEntry, TuiSection, TuiBrowseModel } from "./types.js";
import type { UpdateTarget } from "../update/types.js";

export function isPlugin(row: TuiEntry): boolean {
  return (
    row.rowKind === "plugin" ||
    row.rowKind === "marketplace-plugin" ||
    row.rowKind === "plugin-copy"
  );
}
export function rootRows(section: TuiSection): TuiEntry[] {
  return section.entries.filter(
    (row) =>
      row.rowKind !== "catalog-assignment" &&
      row.rowKind !== "plugin-skill" &&
      row.rowKind !== "plugin-copy",
  );
}
export function selectable(row: TuiEntry) {
  return row.selectable ?? row.target !== null;
}
export function isMarketplace(section: TuiSection) {
  return section.updateTarget?.kind === "marketplace";
}

// Keys describe intent, never inferred authority. Section and parent keys stand
// for their own Update scopes. An inherited copy cannot match a removal key.
function inherited(key: string) {
  return "update-only:" + key;
}

export function retainedSelection(
  sections: readonly TuiSection[],
  selected: ReadonlySet<string>,
) {
  const retained = new Set<string>();
  for (const section of sections) {
    if (!section.selectable) continue;
    if (isMarketplace(section) && selected.has(section.key))
      retained.add(section.key);
    for (const row of section.entries) {
      if (!selectable(row)) continue;
      if (selected.has(row.key)) retained.add(row.key);
      if (row.rowKind === "plugin-copy" && selected.has(inherited(row.key)))
        retained.add(inherited(row.key));
    }
  }
  return retained;
}

// The public set stores opaque keys. Decode them once into action scopes.
// Only an explicit entry may participate in a removal or availability plan.
type SelectionIntent =
  | { kind: "explicit"; entry: TuiEntry }
  | {
      kind: "update";
      target: UpdateTarget;
      copies: readonly string[];
      emptyParents?: readonly string[];
    };

function* intents({
  sections,
  selected,
}: Pick<TuiBrowseModel, "sections" | "selected">): Generator<SelectionIntent> {
  if (!selected.size) return;
  for (const section of sections) {
    if (
      section.updateTarget?.kind === "marketplace" &&
      selected.has(section.key)
    ) {
      const parents = section.entries.filter(
        (row) => row.rowKind === "marketplace-plugin",
      );
      yield {
        kind: "update",
        target: section.updateTarget,
        copies: parents.flatMap((row) => row.copyKeys),
        emptyParents: parents
          .filter((row) => !row.copyKeys.length)
          .map((row) => row.key),
      };
      continue;
    }
    for (const row of section.entries) {
      if (row.rowKind === "marketplace-plugin") {
        if (row.updateTarget && selected.has(row.key))
          yield {
            kind: "update",
            target: row.updateTarget,
            copies: row.copyKeys,
            emptyParents: row.copyKeys.length ? [] : [row.key],
          };
      } else if (
        row.rowKind === "plugin-copy" &&
        row.updateTarget &&
        selected.has(inherited(row.key))
      ) {
        yield { kind: "update", target: row.updateTarget, copies: [row.key] };
      } else if (selected.has(row.key) && selectable(row))
        yield { kind: "explicit", entry: row };
    }
  }
}

export function selection(
  model: Pick<TuiBrowseModel, "sections" | "selected">,
) {
  const checked = new Set<string>(),
    updateCopies = new Set<string>();
  const explicit: TuiEntry[] = [];
  const updates: UpdateTarget[] = [];
  for (const intent of intents(model)) {
    if (intent.kind === "explicit") {
      explicit.push(intent.entry);
      checked.add(intent.entry.key);
    } else {
      updates.push(intent.target);
      for (const key of intent.emptyParents ?? []) checked.add(key);
      for (const key of intent.copies) {
        checked.add(key);
        updateCopies.add(key);
      }
    }
  }
  const hasCopies =
    updates.length > 0 || explicit.some((row) => row.rowKind === "plugin-copy");
  return {
    checked,
    explicit,
    updates,
    updateOnlyCount: updateCopies.size,
    hasCopies,
  };
}

export function checkState(row: TuiEntry, checked: ReadonlySet<string>) {
  if (checked.has(row.key)) return "all";
  if (row.rowKind !== "marketplace-plugin" && row.rowKind !== "catalog-item")
    return "none";
  const keys =
    row.rowKind === "catalog-item" ? row.assignmentKeys : row.copyKeys;
  const taken = keys.filter((key) => checked.has(key)).length;
  return !taken ? "none" : taken === keys.length ? "all" : "some";
}

export function toggleRows(
  model: TuiBrowseModel,
  section: TuiSection,
  focused: TuiEntry | null,
) {
  const wholeSection = model.focus === "sections";
  const rows = wholeSection
    ? rootRows(section).filter(selectable)
    : focused && selectable(focused)
      ? [focused]
      : [];
  if (!rows.length) return model;
  if (model.catalog) return toggleCatalog(model, rows);
  const { checked } = selection(model);
  const selected = new Set(model.selected);
  const clear = rows.every((row) => checkState(row, checked) === "all");
  const whole = wholeSection && isMarketplace(section);
  if (isMarketplace(section) && selected.delete(section.key)) {
    for (const root of rootRows(section)) selected.add(root.key);
  }
  for (const row of rows) {
    if (row.rowKind === "plugin-copy" && selected.delete(row.parentKey)) {
      const parent = section.entries.find((item) => item.key === row.parentKey);
      if (parent?.rowKind === "marketplace-plugin") {
        for (const key of parent.copyKeys) selected.add(inherited(key));
      }
    }
    if (row.rowKind === "marketplace-plugin") {
      for (const key of row.copyKeys) {
        selected.delete(key);
        selected.delete(inherited(key));
      }
    }
    selected.delete(inherited(row.key));
    if (clear || whole) selected.delete(row.key);
    else selected.add(row.key);
  }
  if (whole && !clear) selected.add(section.key);
  return { ...model, selected, notice: null };
}

export function toggleCatalog(
  model: TuiBrowseModel,
  rows: readonly TuiEntry[],
) {
  const keys = rows.flatMap((row) =>
    row.rowKind === "catalog-item" ? row.assignmentKeys : [row.key],
  );
  const selected = new Set(model.selected);
  const clear = keys.every((key) => selected.has(key));
  for (const key of keys)
    if (clear) selected.delete(key);
    else if (model.catalog?.has(key)) selected.add(key);
  return { ...model, selected, notice: null };
}
