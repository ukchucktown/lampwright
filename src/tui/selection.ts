import type { TuiEntry, TuiSection, TuiBrowseModel } from "./types.js";
import type { UpdateTarget } from "../update/types.js";

export function rootRows(section: TuiSection) {
  return section.entries.filter(
    (row) => row.rowKind !== "plugin-skill" && !row.parentKey,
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
      if (row.plugin?.kind === "copy" && selected.has(inherited(row.key)))
        retained.add(inherited(row.key));
    }
  }
  return retained;
}

/** Expand checks for display only. Keep the original scopes for Update. */
export function selection({
  sections,
  selected,
}: Pick<TuiBrowseModel, "sections" | "selected">) {
  const checked = new Set<string>();
  const explicit: TuiEntry[] = [];
  const updates: UpdateTarget[] = [];
  let inheritedCount = 0;
  let hasCopies = false;
  if (selected.size)
    for (const section of sections) {
      const whole = isMarketplace(section) && selected.has(section.key);
      if (whole && section.updateTarget) updates.push(section.updateTarget);
      for (const row of section.entries) {
        const direct = selected.has(row.key);
        if (row.plugin?.kind === "marketplace" && (whole || direct)) {
          if (!whole && row.updateTarget) updates.push(row.updateTarget);
          if (!row.plugin.copyKeys.length) checked.add(row.key);
          for (const key of row.plugin.copyKeys) checked.add(key);
          hasCopies = true;
        } else if (
          row.plugin?.kind === "copy" &&
          selected.has(inherited(row.key))
        ) {
          if (row.updateTarget) updates.push(row.updateTarget);
          checked.add(row.key);
          inheritedCount++;
          hasCopies = true;
        } else if (direct) {
          explicit.push(row);
          checked.add(row.key);
          if (row.plugin?.kind === "copy") hasCopies = true;
        }
      }
    }
  return { checked, explicit, updates, inheritedCount, hasCopies };
}

export function checkState(row: TuiEntry, checked: ReadonlySet<string>) {
  if (checked.has(row.key)) return "all";
  if (row.plugin?.kind !== "marketplace") return "none";
  const keys = row.plugin.copyKeys;
  const taken = keys.filter((key) => checked.has(key)).length;
  return !taken ? "none" : taken === keys.length ? "all" : "some";
}

export function toggleRows(
  model: TuiBrowseModel,
  section: TuiSection,
  rows: readonly TuiEntry[],
) {
  if (!rows.length) return model;
  const { checked } = selection(model);
  const selected = new Set(model.selected);
  const clear = rows.every((row) => checkState(row, checked) === "all");
  const whole = model.focus === "sections" && isMarketplace(section);
  if (isMarketplace(section) && selected.delete(section.key)) {
    for (const root of rootRows(section)) selected.add(root.key);
  }
  for (const row of rows) {
    if (
      row.plugin?.kind === "copy" &&
      row.parentKey &&
      selected.delete(row.parentKey)
    ) {
      const parent = section.entries.find((item) => item.key === row.parentKey);
      if (parent?.plugin?.kind === "marketplace") {
        for (const key of parent.plugin.copyKeys) selected.add(inherited(key));
      }
    }
    if (row.plugin?.kind === "marketplace") {
      for (const key of row.plugin.copyKeys) {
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
