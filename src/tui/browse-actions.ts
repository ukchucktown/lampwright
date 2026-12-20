import type { AvailabilityTarget } from "../availability/types.js";
import type { RemovalTarget } from "../model/types.js";
import type { UpdateTarget } from "../update/types.js";
import { currentEntry, currentSection } from "./browse.js";
import { disabledSelectionTargets } from "./disabled.js";
import { entryTargets, selectionTargets } from "./sections.js";
import type { TuiBrowseState, TuiEntry, TuiSection } from "./types.js";

type UpdateReview =
  | { target: UpdateTarget; hint: true }
  | { target: null; notice: string; hint: boolean };

const multiple: UpdateReview = {
  target: null,
  notice: "Update requires exactly one target.",
  hint: true,
};
const suspended: UpdateReview = {
  target: null,
  notice: "Enable a Suspended target before Update.",
  hint: true,
};

function unavailable(notice: string): UpdateReview {
  return { target: null, notice, hint: false };
}

function updateReview(
  state: TuiBrowseState,
  section: TuiSection | null,
  entry: TuiEntry | null,
  staged: readonly TuiEntry[],
  targets: readonly AvailabilityTarget[],
): UpdateReview {
  if (staged.length) {
    if (
      state.view === "disabled" &&
      staged.some((item) => item.key.startsWith("disabled-entry:"))
    )
      return suspended;
    if (staged.some((item) => item.copyKeys)) {
      const marketplace = state.model.sections.find(
        (candidate) =>
          candidate.updateTarget &&
          state.model.selectedMarketplaces?.has(candidate.key) &&
          candidate.entries.filter((item) => item.copyKeys).length ===
            staged.length &&
          staged.every(
            (item) => item.copyKeys && candidate.entries.includes(item),
          ),
      );
      if (marketplace?.updateTarget)
        return { target: marketplace.updateTarget, hint: true };
      const target = staged.length === 1 ? staged[0]?.updateTarget : null;
      return target ? { target, hint: true } : multiple;
    }
    if (staged.some((item) => state.model.updateOnlyCopies?.has(item.key))) {
      const target = staged.length === 1 ? staged[0]?.updateTarget : null;
      return target ? { target, hint: true } : multiple;
    }
    if (targets.length !== 1) return multiple;
  } else {
    if (section?.key === "system-plugins")
      return unavailable("Runtime-default Plugins are read-only.");
    if (state.model.focus === "sections" && section?.updateTarget)
      return { target: section.updateTarget, hint: true };
    if (!entry) return unavailable("Nothing eligible is focused.");
    if (entry.key.startsWith("disabled-entry:")) return suspended;
    if (entry.rowKind === "plugin-skill")
      return unavailable(
        "Plugin-owned Skills are read-only. Select the complete Plugin.",
      );
    if (entry.key.startsWith("finding:"))
      return unavailable("System Skills are read-only.");
    if (entry.updateTarget) return { target: entry.updateTarget, hint: true };
    if (entry.targets !== undefined)
      return unavailable(
        "This row combines identical copies. Update accepts one target only.",
      );
  }
  const target = targets[0];
  if (target?.kind === "source-group") {
    const group = state.inventory.groups.find(
      (item) => item.id === target.groupId,
    );
    if (group)
      return {
        target: { kind: "source-group", groupId: group.id },
        hint: true,
      };
  } else if (target) return { target, hint: true };
  return unavailable("This row is read-only for Update.");
}

/** Resolve the review destinations, leaving authority to Planning. A copy can
 * have an Update target even when it has no Removal or Availability target. */
export function browseActions(state: TuiBrowseState) {
  const { model } = state;
  const section = currentSection(model);
  const entry = currentEntry(model);
  const selected = model.selected.size > 0;
  const staged = selected
    ? model.sections.flatMap((item) =>
        item.entries.filter((row) => model.selected.has(row.key)),
      )
    : [];
  const disabled = state.view === "disabled";
  const removal: readonly RemovalTarget[] = disabled
    ? []
    : selected
      ? selectionTargets(
          model.sections,
          new Set(
            [...model.selected].filter(
              (key) => !model.updateOnlyCopies?.has(key),
            ),
          ),
        )
      : entry
        ? entryTargets(entry)
        : [];
  const availability = disabled
    ? selected
      ? disabledSelectionTargets(model.sections, model.selected)
      : (entry?.availabilityTargets ?? [])
    : removal;
  const expand = !disabled && entry?.copyKeys;
  const enter = expand
    ? model.expandedPluginRows?.has(entry.key)
      ? "collapse"
      : "expand"
    : removal.length
      ? "remove"
      : null;
  const selectable =
    model.focus === "sections"
      ? section?.selectable === true
      : entry !== null && (entry.selectable ?? entry.target !== null);
  return {
    selectable,
    enter,
    removal,
    availability,
    agentEntry: selected ? (staged.length === 1 ? staged[0] : null) : entry,
    update: updateReview(state, section, entry, staged, availability),
  };
}
