import type {
  CatalogSelection,
  CatalogExportResult,
  createCatalogExporter,
} from "../catalog/index.js";
import { targetKey } from "../model/targets.js";
import { terminalText } from "../terminal-text.js";
import { selection } from "./selection.js";
import type { TuiAction, TuiBrowseState } from "./types.js";

export type TuiExporter = ReturnType<typeof createCatalogExporter>;
export type TuiExportState = {
  readonly screen: "catalog-export";
  readonly browse: TuiBrowseState;
  readonly request: CatalogSelection;
  readonly path: string;
  readonly notice: string | null;
  readonly scrollOffset: number;
} & (
  | {
      readonly stage: "review";
      readonly preview: ReturnType<TuiExporter["review"]>;
    }
  | {
      readonly stage: "path";
      readonly preview: ReturnType<TuiExporter["review"]>;
    }
  | {
      readonly stage: "confirm";
      readonly preview: Awaited<ReturnType<TuiExporter["preview"]>>;
    }
);

// The Update intents preserve an explicit parent even when a single enabled
// copy would draw the same checks. Never feed these selectors to Removal.
function checked(browse: TuiBrowseState) {
  const { explicit, updates } = selection(browse.model);
  const selectors = updates.map(targetKey);
  for (const row of explicit) {
    const targets =
      row.targets ??
      (row.target ? [row.target] : (row.availabilityTargets ?? []));
    selectors.push(...targets.map(targetKey));
  }
  return [...new Set(selectors)];
}
function message(browse: TuiBrowseState, notice: string): TuiBrowseState {
  return { ...browse, model: { ...browse.model, notice } };
}

export async function exportAction(
  exporter: TuiExporter,
  state: TuiBrowseState | TuiExportState,
  action: TuiAction,
): Promise<TuiBrowseState | TuiExportState> {
  const browse = state.screen === "browse" ? state : state.browse;
  if (action.kind === "cancel") return browse;
  try {
    if (
      state.screen === "browse" ||
      (state.stage === "review" &&
        (action.kind === "export-mode" || action.kind === "export-scope"))
    ) {
      const current = state.screen === "browse" ? null : state.request;
      const all = current?.select === "all";
      const scope = current?.scope ?? "both";
      const request: CatalogSelection = {
        select: (action.kind === "export-mode" ? !all : all)
          ? "all"
          : checked(browse),
        scope:
          action.kind !== "export-scope"
            ? scope
            : scope === "both"
              ? "user"
              : scope === "user"
                ? "project"
                : "both",
      };
      const preview = exporter.review(
        request,
        browse.inventory,
        browse.disabledEntries,
      );
      return {
        screen: "catalog-export",
        stage: "review",
        request,
        preview,
        browse,
        path: "",
        notice: null,
        scrollOffset: 0,
      };
    }
    if (state.stage === "review") {
      return action.kind === "select" && state.preview.yaml
        ? { ...state, stage: "path", scrollOffset: 0 }
        : state;
    }
    if (state.stage === "path") {
      if (
        action.kind === "append-query" ||
        action.kind === "delete-query" ||
        action.kind === "clear-query"
      ) {
        const path =
          action.kind === "append-query"
            ? state.path + action.value
            : action.kind === "delete-query"
              ? [...state.path].slice(0, -1).join("")
              : "";
        if (terminalText(path) !== path || path.length > 4096)
          return { ...state, notice: "Enter a single file path." };
        return { ...state, path, notice: null };
      }
      if (action.kind !== "select") return state;
      if (!state.path.trim() || state.path === "-")
        return { ...state, notice: "Enter a file name." };
      const preview = await exporter.preview({
        ...state.request,
        out: state.path,
      });
      if (
        preview.yaml !== state.preview.yaml ||
        JSON.stringify(preview.results) !==
          JSON.stringify(state.preview.results)
      )
        return {
          ...state,
          stage: "review",
          preview,
          notice: "Inventory changed. Review the selection again.",
          scrollOffset: 0,
        };
      if (preview.plan.blocked)
        return {
          ...state,
          notice:
            preview.plan.blocked === "git-protected"
              ? "Git protects this path. Choose another file."
              : "Choose a regular file in an existing, unlinked directory.",
        };
      return {
        ...state,
        stage: "confirm",
        preview,
        notice: null,
        scrollOffset: 0,
      };
    }
    const { plan, approvalId, output } = state.preview;
    if (action.kind !== (approvalId ? "export-replace" : "confirm"))
      return state;
    const saved = await exporter.save(
      { ...state.request, out: state.path },
      plan.planId,
      approvalId ? [approvalId] : [],
    );
    if (saved.kind === "catalog-export-plan")
      return message(
        browse,
        saved.blocked === "unsafe-staging-path"
          ? "Cannot safely replace this file. Choose another path."
          : "The export changed. Review it again before saving.",
      );
    return message(
      browse,
      saved.verified
        ? "Saved Catalog to " + terminalText(output.path)
        : "Could not verify the Catalog. Check the destination before retrying.",
    );
  } catch {
    return message(
      browse,
      "Could not complete the export. Check Inventory and the destination.",
    );
  }
}

const reasons: Record<NonNullable<CatalogExportResult["reason"]>, string> = {
  "system-skill": "The agent supplies this Skill.",
  "runtime-plugin": "The agent supplies this Plugin.",
  "plugin-owned": "Export the owning Plugin instead.",
  "unsupported-owner": "No supported installer owns this item.",
  "unsupported-scope": "The installer cannot preserve this scope.",
  "unsupported-target": "The installer cannot preserve this target.",
  "unknown-source": "The original source is unknown or local.",
  "ambiguous-source": "The source records disagree.",
  "missing-artifact": "The installed files are missing.",
  "local-changes": "The source does not include local changes.",
};

export function exportLines({ browse, preview, request }: TuiExportState) {
  const { inventory } = browse;
  const lines = [
    "Export Catalog",
    (request.select === "all" ? "All" : "Checked") +
      " · " +
      (request.scope === "both"
        ? "User and project"
        : request.scope === "user"
          ? "User"
          : "Project"),
  ];
  if (preview.catalog)
    for (const item of preview.catalog.items) {
      const source =
        item.kind === "skill" ? item.source.directory : item.source.marketplace;
      lines.push(
        "",
        (item.kind === "skill" ? "Skill" : "Plugin") + " · " + item.name,
        [item.source.repository, source].filter(Boolean).join(" · "),
      );
      for (const scope of ["user", "project"] as const) {
        const targets = item.targets[scope];
        if (targets)
          lines.push(
            (scope === "user" ? "User" : "Project") +
              " · " +
              [...targets].sort().join(", "),
          );
      }
    }
  else
    lines.push(
      "",
      request.select !== "all" && !request.select.length
        ? "Nothing checked. Check items first or choose All."
        : "Nothing can be exported in this scope.",
    );
  const excluded = preview.results.filter((r) => r.status === "excluded");
  if (excluded.length) {
    const names = new Map<string, string>();
    for (const row of inventory.installations)
      names.set("installation:" + row.id, row.skill.name);
    for (const row of inventory.plugins)
      names.set("plugin:" + row.id, row.pluginId);
    for (const row of inventory.otherFindings)
      names.set("finding:" + row.id, row.skill.name);
    lines.push("", "Excluded");
    for (const row of excluded)
      lines.push(
        [
          names.get(row.itemId) ?? "Item",
          row.scope,
          row.target,
          row.reason && reasons[row.reason],
        ]
          .filter(Boolean)
          .join(" · "),
      );
  }
  return lines.map(terminalText);
}
