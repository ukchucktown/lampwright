import { catalogItemId, type CatalogItem } from "../catalog/document.js";
import {
  catalogRequests,
  catalogAssignmentKey,
  type CatalogImportAssignment,
  type previewCatalogImport,
} from "../catalog/import.js";
import type { createCatalogPreview } from "../catalog/preview.js";
import { terminalText } from "../terminal-text.js";
import { createBrowseModel } from "./browse.js";
import type {
  TuiBrowseState,
  TuiEntry,
  TuiSection,
  TuiViewport,
} from "./types.js";

type Plan = Awaited<ReturnType<typeof previewCatalogImport>>;
type Result = Plan["results"][number];
export type CatalogBrowser = ReturnType<typeof createCatalogPreview>;
export interface TuiImportReview {
  readonly screen: "catalog-review";
  readonly browse: TuiBrowseState;
  readonly lines: readonly string[];
  readonly scrollOffset: number;
}

const reasons: Record<string, string> = {
  "already-installed": "Already installed.",
  "missing-agent": "The agent is unavailable.",
  "missing-manager": "No supported installer is available.",
  "invalid-workspace":
    "Choose an existing workspace without linked directories.",
  "unsupported-target": "This agent has no supported install route.",
  "unsupported-source": "This Plugin needs a marketplace.",
  "unsupported-scope": "The installer cannot preserve this scope.",
  "extra-readers": "A shared install would reach additional agents.",
  "source-conflict": "An installed item has a different or unverified source.",
  "destination-conflict": "Another item uses this destination.",
  "marketplace-conflict":
    "The marketplace source conflicts or cannot be verified.",
  "protected-destination": "The destination is protected.",
  "unverified-pin": "The installer cannot verify this revision.",
  "invalid-lock": "The Manager lock is malformed.",
  "unsupported-lock": "The Manager cannot use this lock.",
  "suspended-source": "The suspended Skill cannot supply active content.",
};
const prerequisites: Record<string, string> = {
  "create-marketplace": "Create the marketplace",
  "register-marketplace": "Register the marketplace",
  "add-marketplace-entry": "Add the marketplace entry",
  "associate-marketplace": "Keep the marketplace association",
  "resolve-revision": "Resolve the latest revision",
  "verify-revision": "Verify the pinned revision",
};
function describe(row: Result) {
  const text = row.reason
    ? (reasons[row.reason] ?? "Unavailable.")
    : "Eligible for import.";
  const readers = row.readers.length
    ? "Readers: " + row.readers.join(", ") + "."
    : "";
  const required = row.prerequisites.map((p) =>
    p.startsWith("package-trust:")
      ? "Approve temporary " + p.split(":")[2] + " through npx"
      : (prerequisites[p] ?? p),
  );
  return [text, readers, required.join(" · ")].filter(Boolean).join(" ");
}
function source(item: CatalogItem) {
  const pin = item.revision;
  const revision = pin
    ? "version" in pin
      ? "version " + pin.version
      : "commit " + pin.commit.slice(0, 8)
    : "latest";
  return [
    item.source.repository,
    item.kind === "plugin" ? item.source.marketplace : item.source.directory,
    revision,
  ]
    .filter(Boolean)
    .join(" · ");
}
function title(item: CatalogItem) {
  return (item.kind === "skill" ? "Skill" : "Plugin") + " · " + item.name;
}
const assignmentName = (row: Result) => row.target + " · " + row.scope;
const status = {
  eligible: "eligible",
  unchanged: "installed",
  blocked: "blocked",
  skipped: "skipped",
} as const;

export async function openCatalog(
  browser: CatalogBrowser,
  viewport: TuiViewport,
): Promise<TuiBrowseState> {
  const { catalog } = browser;
  const { inventory, plan } = await browser.preview(catalogRequests(catalog));
  const eligible = new Map<string, CatalogImportAssignment>();
  const byItem = new Map<string, Result[]>();
  for (const row of plan.results) {
    const rows = byItem.get(row.itemId) ?? [];
    rows.push(row);
    byItem.set(row.itemId, rows);
  }
  const groups = new Map<
    string,
    { label: string; entries: TuiEntry[]; kind: CatalogItem["kind"] }
  >();
  for (const item of catalog.items) {
    const marketplace = item.kind === "plugin" && item.source.marketplace;
    const label = marketplace || item.source.repository;
    const sectionKey = (marketplace ? "marketplace:" : item.kind + ":") + label;
    const group = groups.get(sectionKey) ?? {
      label,
      entries: [],
      kind: item.kind,
    };
    groups.set(sectionKey, group);
    const itemId = catalogItemId(item);
    const rows = byItem.get(itemId) ?? [];
    const keys: string[] = [];
    const fields = {
      paths: [],
      target: null,
      owner: source(item),
      exposedTo: [],
      note: null,
    };
    const children = rows.map((row, i): TuiEntry => {
      const { scope, target } = row;
      const key = catalogAssignmentKey(row);
      if (row.status === "eligible") {
        eligible.set(key, { itemId, scope, target });
        keys.push(key);
      }
      return {
        ...fields,
        rowKind: "catalog-assignment",
        key,
        parentKey: itemId,
        itemName: item.name,
        treeBranch: i === rows.length - 1 ? "last" : "middle",
        selectable: row.status === "eligible",
        name: item.name + " · " + assignmentName(row),
        rowName: assignmentName(row),
        rowNote: status[row.status],
        detailName: item.name + " · " + assignmentName(row),
        owner: status[row.status],
        description: describe(row) + " " + source(item),
        exposedTo: [target],
      };
    });
    const available = keys.length + " of " + rows.length + " eligible";
    group.entries.push(
      {
        ...fields,
        key: itemId,
        rowKind: "catalog-item",
        assignmentKeys: keys,
        name: item.name,
        expandable: true,
        selectable: keys.length > 0,
        detailName: title(item),
        rowNote: available,
        description: available + ". Press Right to see assignments.",
      },
      ...children,
    );
  }
  const sections: TuiSection[] = [...groups].map(
    ([key, { label, kind, entries }]) => {
      const count = entries.filter((r) => r.rowKind === "catalog-item").length;
      return {
        key,
        label,
        entries,
        detail: count + " " + kind + (count === 1 ? "" : "s"),
        target: null,
        selectable: entries.some((r) => r.selectable),
      };
    },
  );
  return {
    screen: "browse",
    inventory,
    model: { ...createBrowseModel(sections, viewport), catalog: eligible },
  };
}

export async function reviewCatalog(
  browser: CatalogBrowser,
  browse: TuiBrowseState,
): Promise<TuiBrowseState | TuiImportReview> {
  const selected = [...browse.model.catalog!]
    .filter(([key]) => browse.model.selected.has(key))
    .map(([, assignment]) => assignment);
  const notice = (text: string) => ({
    ...browse,
    model: { ...browse.model, notice: text },
  });
  if (!selected.length)
    return notice("Check eligible assignments with Space or Ctrl+A.");
  try {
    const { plan } = await browser.preview(selected);
    const items = new Map(
      browser.catalog.items.map((item) => [catalogItemId(item), item]),
    );
    const lines = [
      "Review Catalog import",
      "Preview only. Nothing has changed.",
    ];
    if (selected.some((a) => a.scope === "project"))
      lines.push("Workspace: " + terminalText(browser.workspace));
    const operations = new Map(
      plan.actions.flatMap((action) =>
        action.assignments.map(
          (a) => [catalogAssignmentKey(a), action] as const,
        ),
      ),
    );
    for (const row of plan.results) {
      const item = items.get(row.itemId)!;
      const action = operations.get(catalogAssignmentKey(row));
      const operation =
        action?.operation === "reuse-skill"
          ? "Reuse installed Skill"
          : action
            ? "Install"
            : status[row.status];
      lines.push(
        "",
        title(item) + " · " + source(item),
        operation + " · " + assignmentName(row),
        describe(row),
      );
    }
    if (plan.actions.some((a) => a.network))
      lines.push(
        "",
        "Installation requires network access and separate approval.",
      );
    return { screen: "catalog-review", browse, lines, scrollOffset: 0 };
  } catch {
    return notice("Could not refresh the destination. No changes were made.");
  }
}
