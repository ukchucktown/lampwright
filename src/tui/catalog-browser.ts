import type { RevisionDecision } from "../catalog/revisions.js";
import type { CatalogSession } from "../catalog/execute.js";
import type { TuiAction } from "./types.js";
import { currentEntry, reduceBrowse } from "./browse.js";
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
export type CatalogBrowser =
  ReturnType<typeof createCatalogPreview> | CatalogSession;
type Review = {
  stage: "review";
  selected: CatalogImportAssignment[];
  plan: Plan;
  lookups: string[];
  activations: string[];
  activated: boolean;
  decisions: RevisionDecision[];
  accepted: string[];
  pending: RevisionDecision[];
  approved: boolean;
  packageTrust: string | undefined;
  trusted: boolean;
  available: boolean;
};
type Editor = {
  stage: "targets";
  item: CatalogItem;
  scope: "user" | "project";
  targets: CatalogItem["targets"];
};
type Running = { stage: "executing"; review: Review; cancel: AbortController };
type Report = Awaited<ReturnType<CatalogSession["execute"]>>;
export type TuiImportReview = (
  Review | Editor | Running | { stage: "report"; report: Report | null }
) & {
  readonly screen: "catalog-review";
  readonly browse: TuiBrowseState;
  readonly lines: readonly string[];
  readonly scrollOffset: number;
};

const reasons: Record<string, string> = {
  "stale-or-unapproved": "Review the current Catalog and destination again.",
  "catalog-changed": "The Catalog file changed. Reopen it before you retry.",
  "destination-changed":
    "The destination changed. Review the assignments again.",
  "lookup-failed":
    "GitHub revision lookup failed. Check the repository and network.",
  "unsupported-route": "This installation is not available yet.",
  "unsupported-replacement":
    "This Owner cannot refresh the same revision safely.",
  "unverified-existing-revision": "The installed commit cannot be verified.",
  "unsupported-upgrade": "The Owner cannot safely update all existing copies.",
  "upgrade-failed":
    "An existing copy may have changed. Check the observed revision and preview again to retry missing assignments.",
  "upgrade-unverified":
    "The updated commit could not be verified. New assignments stopped.",
  "upgrade-approval-required": "Upgrade not approved. The item was skipped.",
  "replace-approval-required": "Replacement not approved.",
  "revision-changed": "The proposed revision changed. Review the item again.",
  "owner-refreshed": "Owner refresh verified.",
  "version-review-required":
    "Existing copies require a separate version review.",
  "unverified-revision": "Could not verify the commit.",
  "unverified-reuse": "Cannot safely reuse the installed Skill.",
  "install-failed":
    "The installation failed. Inspect the destination before retrying.",
  "partial-write": "Some files may have changed. Check the destination.",
  "verification-failed": "Could not verify the installation.",
  cancelled: "Cancelled before any destination write for this assignment.",
  "activation-approval-required": "Approve the Plugin activation first.",
  "plugin-dependencies":
    "The Plugin requests dependencies outside this selection.",
  "remote-marketplace":
    "The publisher must add this entry to the remote marketplace.",
  "registration-failed": "The Manager could not register the marketplace.",
  "registration-unverified":
    "Could not verify marketplace registration. Check the native settings.",
  "definition-failed": "Could not safely save the marketplace definition.",
  "already-installed": "Already installed.",
  "missing-agent": "The agent is unavailable.",
  "missing-manager": "No supported installer is available.",
  "invalid-workspace":
    "Choose an existing workspace without linked directories.",
  "unsupported-target": "This agent has no supported install route.",
  "association-conflict":
    "The Antigravity source association is missing, invalid or already claimed.",
  "conversion-failed": "Could not verify Antigravity’s private conversion.",
  "checkout-failed": "Could not retrieve the approved GitHub source.",
  "plugin-name-mismatch": "The Plugin name does not match its source manifest.",
  "unsupported-codex-source": "Codex needs a verified GitHub source on main.",
  "unsupported-source": "This Plugin needs a marketplace.",
  "unsupported-scope": "The installer cannot preserve this scope.",
  "extra-readers": "A shared install would reach additional agents.",
  "source-conflict": "An installed item has a different or unverified source.",
  "destination-conflict": "Another item uses this destination.",
  "marketplace-conflict":
    "The marketplace source conflicts or cannot be verified.",
  "protected-destination": "The destination is protected.",
  "pin-conflict": "The marketplace entry does not already specify this commit.",
  "unverified-pin": "The installer cannot verify this revision.",
  "invalid-lock": "The Manager lock is malformed.",
  "unsupported-lock": "The Manager cannot use this lock.",
  "suspended-source": "The suspended Skill cannot supply active content.",
};
const prerequisites: Record<string, string> = {
  "verify-plugin-dependencies":
    "Check for dependencies and block any additional installations",
  "activate-plugin": "Install and activate the complete Plugin",
  "create-marketplace": "Create the marketplace",
  "register-marketplace": "Register the marketplace",
  "add-marketplace-entry": "Add the marketplace entry",
  "associate-marketplace": "Keep the marketplace association",
  "resolve-revision": "Resolve the latest revision",
  "verify-revision": "Verify the pinned revision",
};
function describe(row: Result, eligible = "Eligible for import.") {
  const text = row.reason ? (reasons[row.reason] ?? "Unavailable.") : eligible;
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
const assignmentName = (row: CatalogImportAssignment) =>
  row.target + " · " + row.scope;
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
        scope,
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
    model: {
      ...createBrowseModel(sections, viewport),
      catalog: eligible,
      ...("execute" in browser ? { session: browser } : {}),
    },
  };
}

export async function reviewCatalog(
  browser: CatalogBrowser,
  browse: TuiBrowseState,
  replace = false,
): Promise<TuiBrowseState | TuiImportReview> {
  const row = currentEntry(browse.model);
  const selected = replace
    ? row?.rowKind === "catalog-assignment" && row.rowNote === "installed"
      ? [{ itemId: row.parentKey, target: row.exposedTo[0]!, scope: row.scope }]
      : []
    : [...browse.model.catalog!]
        .filter(([key]) => browse.model.selected.has(key))
        .map(([, assignment]) => assignment);
  const notice = (text: string) => ({
    ...browse,
    model: { ...browse.model, notice: text },
  });
  if (!selected.length)
    return notice("Check eligible assignments with Space or Ctrl+A.");
  try {
    const { plan } = await browser.preview(selected, replace);
    const { lines, lookups, activations, packageTrust } = reviewDetails(
      browser,
      plan,
      selected,
      new Set(),
    );
    return {
      screen: "catalog-review",
      stage: "review",
      browse,
      lines,
      scrollOffset: 0,
      selected,
      decisions: [],
      pending: [],
      accepted: [],
      plan,
      lookups,
      activations,
      activated: !activations.length,
      packageTrust,
      approved: !lookups.length,
      trusted: !packageTrust,
      available: !!plan.actions.length && !!browse.model.session,
    };
  } catch {
    return notice("Could not refresh the destination. No changes were made.");
  }
}

const agents = ["universal", "claude-code", "codex", "antigravity"];
function editorLines({ item, targets, scope }: Editor) {
  return [
    "Targets for " + item.name + " · " + scope,
    ...agents.map(
      (agent, i) =>
        i +
        1 +
        "  " +
        (targets[scope]?.includes(agent) ? "[x] " : "[ ] ") +
        agent,
    ),
    "This run only. Check assignments after you replan.",
  ];
}
export function editTargets(
  browse: TuiBrowseState,
): TuiImportReview | TuiBrowseState {
  const row = currentEntry(browse.model);
  const itemId = row?.parentKey ?? row?.key;
  const item = browse.model.session?.catalog.items.find(
    (i) => catalogItemId(i) === itemId,
  );
  if (!item || item.kind !== "skill")
    return {
      ...browse,
      model: { ...browse.model, notice: "Focus a Skill to edit targets." },
    };
  const editor: Editor = {
    stage: "targets",
    item,
    targets: item.targets,
    scope:
      row?.rowKind === "catalog-assignment"
        ? row.scope
        : item.targets.user
          ? "user"
          : "project",
  };
  return {
    ...editor,
    screen: "catalog-review",
    browse,
    scrollOffset: 0,
    lines: editorLines(editor),
  };
}
export function importControls(state: TuiImportReview) {
  if (state.stage === "targets")
    return (
      "1–4 toggle · " +
      (state.targets.user && state.targets.project ? "s scope · " : "") +
      "Enter replan · Esc back"
    );
  if (state.stage === "executing") return "Esc stop import";
  if (state.stage === "report" || !state.available) return "Esc back · q quit";
  if (!state.approved) return "l allow GitHub lookups · Esc back";
  const choice = state.pending[0];
  if (choice)
    return (
      (choice.operation === "replace" ? "r replace" : "u upgrade") +
      " · n skip item · Esc back"
    );
  if (!state.activated) return "a allow Plugin activation · Esc back";
  if (!state.trusted)
    return (
      "p trust " + state.packageTrust!.split(":")[1] + " download · Esc back"
    );
  return "y install checked items · Esc back";
}

async function refresh(browse: TuiBrowseState, session: CatalogSession) {
  const updated = await openCatalog(session, browse.model.viewport);
  const model = reduceBrowse(
    {
      ...browse.model,
      sections: updated.model.sections,
      catalog: updated.model.catalog!,
      session,
      notice: null,
      selected: new Set(
        [...browse.model.selected].filter((key) =>
          updated.model.catalog!.has(key),
        ),
      ),
    },
    { kind: "viewport", viewport: browse.model.viewport },
  );
  return { ...updated, model };
}

export async function importAction(
  state: TuiImportReview,
  action: TuiAction,
): Promise<TuiImportReview | TuiBrowseState> {
  const { browse } = state;
  if (state.stage === "executing") {
    if (action.kind === "cancel") state.cancel.abort();
    return state;
  }
  if (action.kind === "cancel") return browse;
  if (state.stage === "targets") {
    const { scope, targets } = state;
    if (action.kind === "select") {
      try {
        const updated = browse.model.session!.revise(
          catalogItemId(state.item),
          targets,
        );
        return await refresh(browse, updated);
      } catch {
        return {
          ...state,
          lines: [...editorLines(state), "Could not refresh the destination."],
        };
      }
    }
    const next = { ...state, scrollOffset: 0 };
    if (action.kind === "import-scope" && targets.user && targets.project)
      next.scope = scope === "user" ? "project" : "user";
    if (action.kind === "import-target") {
      const agent = agents[action.index];
      if (!agent) return state;
      const list = new Set(targets[scope]);
      if (!list.delete(agent)) list.add(agent);
      if (!list.size)
        return {
          ...state,
          lines: [
            ...editorLines(state),
            "Keep at least one target or uncheck this Skill.",
          ],
        };
      next.targets = { ...targets, [scope]: [...list] };
    }
    return { ...next, lines: editorLines(next) };
  }
  if (state.stage !== "review" || !state.available) return state;
  if (action.kind === "import-lookup" && !state.approved) {
    const decisions = await browse.model.session!.resolve(
      state.plan,
      state.lookups,
    );
    return withDecisions(
      { ...state, decisions, approved: true },
      decisions.filter((d) => d.approvalId),
      [],
    );
  }
  const choice = state.pending[0];
  if (choice) {
    const yes =
      choice.operation === "replace" ? "import-replace" : "import-upgrade";
    if (action.kind !== yes && action.kind !== "import-decline") return state;
    const pending = state.pending.slice(1);
    const accepted =
      action.kind === yes
        ? [...state.accepted, choice.approvalId!]
        : state.accepted;
    return withDecisions(state, pending, accepted);
  }
  if (action.kind === "import-activate" && state.approved && !state.activated)
    return { ...state, activated: true };
  if (
    action.kind === "import-trust" &&
    state.approved &&
    state.activated &&
    !state.trusted
  )
    return { ...state, trusted: true };
  if (
    action.kind !== "confirm" ||
    !state.approved ||
    !state.activated ||
    !state.trusted
  )
    return state;
  return {
    screen: "catalog-review",
    stage: "executing",
    browse,
    review: state,
    cancel: new AbortController(),
    scrollOffset: 0,
    lines: ["Importing checked items…"],
  };
}

export async function finishImport(
  state: TuiImportReview & Running,
): Promise<TuiImportReview> {
  const { review, browse } = state;
  const session = browse.model.session!;
  let report: Report | null = null;
  let refreshed = browse;
  const lines = ["Catalog import results"];
  try {
    report = await session.execute(
      review.selected,
      review.plan,
      {
        confirmed: true,
        approvals: [
          ...review.lookups,
          ...review.activations,
          ...review.accepted,
        ],
        decisions: review.decisions,
        packageTrust: review.packageTrust,
      },
      state.cancel.signal,
    );
    const items = new Map(
      session.catalog.items.map((item) => [catalogItemId(item), item]),
    );
    for (const revision of report.revisions) {
      if (!revision.current.length || !revision.observed) continue;
      for (const row of revision.observed)
        lines.push(
          items.get(row.itemId)!.name +
            " · " +
            assignmentName(row) +
            " · now " +
            (row.commit ?? "unverified"),
        );
    }
    for (const row of report.results) {
      const item = items.get(row.itemId)!;
      lines.push(
        "",
        title(item) + " · " + assignmentName(row),
        row.status +
          (row.reason ? " · " + (reasons[row.reason] ?? row.reason) : ""),
      );
    }
  } catch {
    lines.push(
      "Could not verify the current Catalog. Reopen it before retrying.",
    );
  }
  try {
    refreshed = await refresh(browse, session);
  } catch {
    lines.push("Could not refresh Inventory. Reopen the Catalog.");
  }
  return {
    screen: "catalog-review",
    stage: "report",
    browse: refreshed,
    report,
    lines,
    scrollOffset: 0,
  };
}

function withDecisions(
  state: TuiImportReview & Review,
  pending: RevisionDecision[],
  accepted: string[],
): TuiImportReview {
  const active = pending[0];
  const lines = active
    ? ["Decision required", ...revisionLines(active, state.browse)]
    : [];
  for (const d of state.decisions)
    if (!pending.includes(d))
      lines.push(...revisionLines(d, state.browse, accepted));
  const skipped = new Set(
    state.decisions
      .filter(
        (d) =>
          d.reason ||
          (d.approvalId &&
            !accepted.includes(d.approvalId) &&
            !pending.includes(d)),
      )
      .map((d) => d.itemId),
  );
  const details = reviewDetails(
    state.browse.model.session!,
    state.plan,
    state.selected,
    skipped,
  );
  const { activations } = details;
  return {
    ...state,
    pending,
    accepted,
    activations,
    activated: !activations.length,
    trusted: !details.packageTrust,
    packageTrust: details.packageTrust,
    available: state.plan.actions.some(
      (a) => !skipped.has(a.assignments[0]!.itemId),
    ),
    scrollOffset: 0,
    lines: [...lines, ...details.lines],
  };
}

function revisionLines(
  d: RevisionDecision,
  browse: TuiBrowseState,
  accepted?: string[],
) {
  const item = browse.model.session!.catalog.items.find(
    (i) => catalogItemId(i) === d.itemId,
  )!;
  const action = d.reason
    ? (reasons[d.reason] ?? d.reason)
    : d.approvalId && accepted
      ? accepted.includes(d.approvalId)
        ? "Approved " + d.operation
        : "Skipped"
      : d.operation;
  return [
    title(item) + " · " + action,
    ...d.current.map(
      (c) =>
        c.target +
        " · " +
        c.scope +
        " · " +
        (c.version ? "version " + c.version + " · " : "") +
        (c.commit ?? "unknown commit"),
    ),
    "Proposed commit: " + (d.proposed ?? "unavailable"),
    "",
  ];
}

function reviewDetails(
  browser: CatalogBrowser,
  plan: Plan,
  selected: CatalogImportAssignment[],
  skipped: Set<string>,
) {
  const items = new Map(
    browser.catalog.items.map((item) => [catalogItemId(item), item]),
  );
  const lines = ["Review Catalog import", "Nothing has changed."];
  const grants = new Set(
    plan.actions
      .filter((a) => !skipped.has(a.assignments[0]!.itemId))
      .flatMap((a) => a.approvals),
  );
  const activations = [...grants].filter((g) => g.startsWith("activate-"));
  const lookups = [...grants].filter((g) => g.startsWith("lookup-"));
  const packageTrust = [...grants]
    .find((g) => g.startsWith("package-trust:"))
    ?.slice("package-trust:".length);
  if (lookups.length)
    lines.push(
      "GitHub lookup for each new repository and network access for installation.",
    );
  if (packageTrust)
    lines.push(
      "Temporary npm download and private cache via npx for " +
        packageTrust.split(":")[1] +
        ".",
    );
  if (activations.length)
    lines.push(
      "The selected agents may activate the listed Plugins, including hooks. Dependencies stop installation.",
    );
  if (selected.some((a) => !skipped.has(a.itemId) && a.scope === "project"))
    lines.push("Workspace: " + terminalText(browser.workspace));
  const operations = new Map(
    plan.actions.flatMap((action) =>
      action.assignments.map((a) => [catalogAssignmentKey(a), action] as const),
    ),
  );
  for (const row of plan.results) {
    if (skipped.has(row.itemId)) continue;
    const item = items.get(row.itemId)!;
    const action = operations.get(catalogAssignmentKey(row));
    const operation =
      action?.operation === "replace-plugin"
        ? "Replace through Owner"
        : action?.operation === "reuse-skill"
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

  return { lines, lookups, activations, packageTrust };
}
