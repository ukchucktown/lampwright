import { compareText as compare } from "../model/order.js";
import { terminalText } from "../terminal-text.js";
import type {
  Installation,
  InstallationGroup,
  Inventory,
  LogicalSkill,
  PluginBoundary,
  RemovalTarget,
} from "../model/types.js";
import {
  agentLabel,
  skillRowAgentIds,
  antigravityDetail,
  inventoryAgentLabels,
} from "./agent-label.js";
import type { TuiEntry, TuiSection } from "./types.js";

/**
 * Projects an Inventory into the sections the terminal browses.
 *
 * Every fact here is read from declared evidence: Groups decide bundles,
 * `exposedTo` decides agents, `runtimeDefault` decides what an agent ships with
 * itself, and System Skill findings decide what is out of reach. Nothing is
 * inferred from a name or a path.
 *
 * Rows with no shared source that the Inventory's identity hints relate by both
 * name and content hash are shown as one row. That is presentation only: the
 * Inventory keeps each copy as its own record, and the row targets every copy.
 */
export function createTuiSections(inventory: Inventory): readonly TuiSection[] {
  const installations = new Map(
    inventory.installations.map((item) => [item.id, item]),
  );
  const groupById = new Map(inventory.groups.map((group) => [group.id, group]));
  const pluginOwned = new Set(
    inventory.plugins.flatMap((plugin) => plugin.installationIds),
  );

  const copyKeys = identicalCopyKeys(inventory);

  const entryFor = (logical: LogicalSkill): TuiEntry => {
    const members = logical.installationIds
      .map((id) => installations.get(id))
      .filter((item): item is Installation => item !== undefined);
    const paths = members.flatMap((item) => [
      item.location.path,
      ...(item.removal.supplementalArtifacts ?? []).map(
        (artifact) => artifact.location.path,
      ),
    ]);
    return {
      key: `skill:${logical.id}`,
      name: logical.skill.name,
      description: logical.skill.description,
      ...skillAgents(members),
      paths,
      owner: ownerLabel(members),
      ...entryNotes(logical, members),
      target: { kind: "logical-skill", logicalSkillId: logical.id },
      addAgentInstallations: members.filter(
        (item) => item.agentDestinations?.length,
      ),
      availabilityTargets: [
        { kind: "logical-skill", logicalSkillId: logical.id },
      ],
    };
  };

  const visibleInstallation = (item: Installation): boolean =>
    item.harnessExposures.length === 0 ||
    item.harnessExposures.some((exposure) => exposure.status !== "disabled");
  const ordinarySkills = inventory.logicalSkills.filter(
    (logical) => !logical.installationIds.some((id) => pluginOwned.has(id)),
  );
  const skills = ordinarySkills.filter((logical) =>
    logical.installationIds
      .map((id) => installations.get(id))
      .filter((item): item is Installation => item !== undefined)
      .some(visibleInstallation),
  );
  // An Installation with no strong identity evidence belongs to no Logical
  // Skill. Listing only Logical Skills would make it invisible, so it stands
  // for itself and targets its own physical occurrence.
  const covered = new Set(
    inventory.logicalSkills.flatMap((logical) => logical.installationIds),
  );
  const loneEntries = inventory.installations
    .filter(
      (item) =>
        !covered.has(item.id) &&
        !pluginOwned.has(item.id) &&
        visibleInstallation(item),
    )
    .map((item): TuiEntry => ({
      key: `installation:${item.id}`,
      name: item.skill.name,
      description: item.skill.description,
      ...skillAgents([item]),
      paths: [
        item.location.path,
        ...(item.removal.supplementalArtifacts ?? []).map(
          (artifact) => artifact.location.path,
        ),
      ],
      owner: item.manager?.id ?? item.ownership.kind,
      ...entryNotes(null, [item]),
      target: { kind: "installation", installationId: item.id },
      addAgentInstallations: item.agentDestinations?.length ? [item] : [],
      availabilityTargets: [{ kind: "installation", installationId: item.id }],
    }));
  const sections: TuiSection[] = [];

  for (const group of [...inventory.groups].sort(
    (left, right) => memberCount(right, skills) - memberCount(left, skills),
  )) {
    const members = skills.filter((logical) => logical.groupId === group.id);
    const allMembers = ordinarySkills.filter(
      (logical) => logical.groupId === group.id,
    );
    if (members.length === 0) continue;
    sections.push({
      key: `group:${group.id}`,
      label: group.label,
      detail: `${evidenceLabel(group)} · ${group.scope.kind}`,
      selectable: true,
      // A hidden fully disabled member must not ride along in a Removal Group
      // target merely because every visible row was selected.
      target:
        members.length === allMembers.length
          ? { kind: "source-group", groupId: group.id }
          : null,
      entries: sorted(members.map(entryFor)),
    });
  }

  const ungrouped = skills.filter(
    (logical) => logical.groupId === null || !groupById.has(logical.groupId),
  );
  if (ungrouped.length > 0 || loneEntries.length > 0)
    sections.push({
      key: "ungrouped",
      label: "No shared source",
      detail: "no Owner records these together",
      selectable: true,
      target: null,
      entries: sorted(
        combineIdenticalCopies(
          [
            ...ungrouped.map((logical) => ({
              entry: entryFor(logical),
              members: logical.installationIds
                .map((id) => installations.get(id))
                .filter((item): item is Installation => item !== undefined),
            })),
            ...loneEntries.map((entry) => ({
              entry,
              members: inventory.installations.filter(
                (item) => entry.key === `installation:${item.id}`,
              ),
            })),
          ],
          copyKeys,
        ),
      ),
    });

  const marketplaces = new Map<string, PluginBoundary[]>();
  for (const plugin of inventory.plugins) {
    if (plugin.runtimeDefault || !plugin.marketplace) continue;
    const members = marketplaces.get(plugin.marketplace.id) ?? [];
    members.push(plugin);
    marketplaces.set(plugin.marketplace.id, members);
  }
  for (const [id, members] of [...marketplaces].sort(([a], [b]) =>
    compare(a, b),
  )) {
    const names = [
      ...new Set(members.map((member) => member.marketplace!.name)),
    ].sort(compare);
    const rows = new Map<string, PluginBoundary[]>();
    for (const member of members) {
      const key =
        member.marketplace!.pluginKey === null
          ? `boundary:${member.id}`
          : `plugin:${member.marketplace!.pluginKey}`;
      const copies = rows.get(key) ?? [];
      copies.push(member);
      rows.set(key, copies);
    }
    const entries = [...rows.values()]
      .map((copies) => {
        copies.sort((a, b) => compare(a.id, b.id));
        const anchor = copies[0]!;
        const key = `marketplace-plugin:${anchor.id}`;
        const agents = [
          ...new Set(copies.flatMap((copy) => copy.exposedTo)),
        ].sort(compare);
        const projected = copies.map((copy) => {
          const [boundary, ...skills] = pluginEntries(copy, installations);
          return {
            copy,
            boundary: boundary!,
            skills,
            names: new Set(skills.map((s) => s.name)),
          };
        });
        // Compare names only for the display count. Each copy keeps its own identity.
        const allNames = new Set(projected.flatMap((item) => [...item.names]));
        const differences = projected.flatMap((item) => {
          const missing = [...allNames].filter((name) => !item.names.has(name));
          return missing.length
            ? [
                inventoryAgentLabels(item.copy.exposedTo, "detail").join(", ") +
                  " lacks " +
                  missing.join(", ") +
                  ".",
              ]
            : [];
        });
        const displayName = anchor.pluginId.split("@")[0] || anchor.pluginId;
        const parent: TuiEntry = {
          key,
          rowKind: "plugin",
          name: anchor.pluginId,
          rowName: displayName,
          detailName: displayName,
          plugin: {
            kind: "marketplace",
            skillCount: allNames.size,
            copyKeys: projected
              .filter((item) => item.copy.availability.status !== "disabled")
              .map((item) => item.boundary.key),
          },
          description: [
            inventoryAgentLabels(agents, "detail").join(", "),
            ...differences,
            "Enter toggles copies. Press u to review Update across agents.",
          ].join(" · "),
          paths: [],
          exposedTo: agents,
          note: null,
          owner: names.join(", "),
          target: null,
          selectable: true,
          expandable: true,
          updateTarget: {
            kind: "marketplace-plugin",
            pluginBoundaryId: anchor.id,
          },
        };
        const children = projected.flatMap(
          ({ copy, boundary, skills }, index) => {
            const scopeLabel = terminalText(
              marketplaceScopeLabel(copy.marketplace!),
            );
            const copyVersion = copy.version
              ? "version " + terminalText(copy.version)
              : "unknown version";
            const treeBranch: TuiEntry["treeBranch"] =
              index === copies.length - 1 ? "last" : "middle";
            const enabled = copy.availability.status !== "disabled";
            const suffix = [
              copyVersion,
              scopeLabel,
              copy.availability.status,
            ].join(" · ");
            const name = (agents: readonly string[]) =>
              `  ${agents.join(", ")} · ${suffix}`;
            return [
              {
                ...boundary,
                parentKey: key,
                treeBranch,
                expandable: skills.length > 0,
                name: name(copy.exposedTo.map(agentLabel)),
                rowName: inventoryAgentLabels(copy.exposedTo, "compact").join(
                  ", ",
                ),
                detailName: inventoryAgentLabels(copy.exposedTo, "detail").join(
                  ", ",
                ),
                note: null,
                plugin: {
                  kind: "copy" as const,
                  version: copyVersion,
                  scope: scopeLabel,
                  status: copy.availability.status,
                },
                description: displayName + " · " + suffix,
                target: enabled ? boundary.target : null,
                availabilityTargets: enabled
                  ? (boundary.availabilityTargets ?? [])
                  : [],
                updateTarget: {
                  kind: "plugin" as const,
                  pluginBoundaryId: copy.id,
                },
              },
              ...skills.map((skill) => ({
                ...skill,
                parentKey: boundary.key,
                plugin: { kind: "owned" as const, parentBranch: treeBranch },
              })),
            ];
          },
        );
        return { parent, children };
      })
      .sort(
        (a, b) =>
          compare(a.parent.name, b.parent.name) ||
          compare(a.parent.key, b.parent.key),
      );
    sections.push({
      key: `marketplace:${id}`,
      label: names.join(" / "),
      detail: "Plugin marketplace",
      selectable: true,
      target: null,
      updateTarget: { kind: "marketplace", marketplaceId: id },
      entries: entries.flatMap(({ parent, children }) => [parent, ...children]),
    });
  }
  const inventoryPlugins = inventory.plugins.filter(
    (plugin) =>
      !plugin.runtimeDefault &&
      !plugin.marketplace &&
      plugin.availability.status !== "disabled",
  );
  if (inventoryPlugins.length > 0)
    sections.push({
      key: "plugins",
      label: "Plugins",
      detail:
        "select a custom Plugin parent: enter reviews removal, d reviews disable, and u reviews Update",
      selectable: true,
      target: null,
      entries: [...inventoryPlugins]
        .sort((left, right) =>
          compare(pluginDisplayName(left), pluginDisplayName(right)),
        )
        .flatMap((plugin) => pluginTree(pluginEntries(plugin, installations))),
    });

  const system = inventory.otherFindings.filter(
    (finding) => finding.classification === "system-skill",
  );
  if (system.length > 0)
    sections.push({
      key: "system",
      label: "System skills",
      detail:
        "supplied by an agent runtime or its account service; not removable",
      selectable: false,
      target: null,
      entries: sorted(
        system.map((finding) => ({
          key: `finding:${finding.id}`,
          name: finding.skill.name,
          description: finding.skill.description,
          exposedTo: finding.agentId === null ? [] : [finding.agentId],
          paths: [finding.location.path],
          owner: systemSkillOwner(finding.metadata),
          note: "protected",
          target: null,
        })),
      ),
    });

  const systemPlugins = systemPluginSection(inventory.plugins, installations);
  if (systemPlugins !== null)
    sections.push({
      ...systemPlugins,
      entries: pluginTree(systemPlugins.entries),
    });

  return sections;
}

/** Inventory folds ordinary Plugin boundaries too. Disabled keeps its flat list. */
function pluginTree(entries: readonly TuiEntry[]): TuiEntry[] {
  let parentKey: string | undefined;
  return entries.map((entry) => {
    if (entry.rowKind === "plugin") {
      parentKey = entry.key;
      return {
        ...entry,
        expandable:
          entry.plugin?.kind === "boundary" && entry.plugin.skillCount > 0,
      };
    }
    return parentKey ? { ...entry, parentKey } : entry;
  });
}
export function systemPluginSection(
  plugins: readonly PluginBoundary[],
  installations: ReadonlyMap<Installation["id"], Installation>,
): TuiSection | null {
  const runtime = plugins.filter((plugin) => plugin.runtimeDefault);
  if (runtime.length === 0) return null;
  return {
    key: "system-plugins",
    label: "System plugins",
    detail: "supplied by an agent runtime · protected",
    selectable: false,
    target: null,
    entries: runtime
      .sort(
        (left, right) =>
          compare(pluginDisplayName(left), pluginDisplayName(right)) ||
          compare(left.id, right.id),
      )
      .flatMap((plugin) => pluginEntries(plugin, installations)),
  };
}

function skillAgents(
  members: readonly Installation[],
): Pick<TuiEntry, "exposedTo" | "rowAgentLabels"> {
  const exposedTo = [
    ...new Set(members.flatMap((item) => item.exposedTo)),
  ].sort(compare);
  const rowAgentLabels = skillRowAgentIds(exposedTo);
  return rowAgentLabels.length === exposedTo.length
    ? { exposedTo }
    : { exposedTo, rowAgentLabels };
}

interface RowWithMembers {
  readonly entry: TuiEntry;
  readonly members: readonly Installation[];
}

/**
 * Maps each Installation that shares both a name hint and a content-hash hint
 * with another Installation to a key that is equal exactly for such copies.
 * A matching name alone, or a matching hash alone, yields no key.
 */
function identicalCopyKeys(
  inventory: Inventory,
): ReadonlyMap<Installation["id"], string> {
  const nameHint = new Map<Installation["id"], number>();
  const hashHint = new Map<Installation["id"], number>();
  inventory.identityHints.forEach((hint, index) => {
    const byKind = hint.evidence.kind === "name" ? nameHint : hashHint;
    for (const id of hint.installationIds) byKind.set(id, index);
  });
  const keys = new Map<Installation["id"], string>();
  for (const [id, name] of nameHint) {
    const hash = hashHint.get(id);
    if (hash !== undefined) keys.set(id, `${String(name)}:${String(hash)}`);
  }
  return keys;
}

function combineIdenticalCopies(
  rows: readonly RowWithMembers[],
  copyKeys: ReadonlyMap<Installation["id"], string>,
): readonly TuiEntry[] {
  const sets = new Map<string, RowWithMembers[]>();
  const single: TuiEntry[] = [];
  for (const row of rows) {
    const keys = new Set(row.members.map((item) => copyKeys.get(item.id)));
    const [key] = keys;
    // A row joins a set only when every one of its members is the same copy.
    if (keys.size !== 1 || key === undefined || row.entry.target === null) {
      single.push(row.entry);
      continue;
    }
    sets.set(key, [...(sets.get(key) ?? []), row]);
  }
  for (const set of sets.values()) {
    const ordered = [...set].sort((left, right) =>
      compare(left.entry.key, right.entry.key),
    );
    const first = ordered[0]!.entry;
    if (ordered.length === 1) {
      single.push(first);
      continue;
    }
    const members = ordered.flatMap((row) => row.members);
    single.push({
      key: `copies:${ordered.map((row) => row.entry.key).join("+")}`,
      name: first.name,
      description: first.description,
      ...skillAgents(members),
      paths: ordered.flatMap((row) => row.entry.paths),
      owner: [...new Set(ordered.map((row) => row.entry.owner))].join(", "),
      ...entryNotes(null, members),
      target: first.target,
      addAgentInstallations: ordered.flatMap(
        (row) => row.entry.addAgentInstallations ?? [],
      ),
      targets: ordered.flatMap((row) =>
        row.entry.target === null ? [] : [row.entry.target],
      ),
      availabilityTargets: ordered.flatMap(
        (row) => row.entry.availabilityTargets ?? [],
      ),
    });
  }
  return single;
}

/** Names the declared source of a Skill that an account service supplies. */
function systemSkillOwner(metadata: Readonly<Record<string, unknown>>): string {
  const synced = metadata["claude-code-synced-skill"];
  const source =
    typeof synced === "object" && synced !== null && "source" in synced
      ? synced.source
      : null;
  return typeof source === "string"
    ? `account sync · ${source}`
    : "agent runtime";
}

function evidenceLabel(group: InstallationGroup): string {
  return group.evidence.kind === "manager-source"
    ? group.evidence.managerId
    : group.evidence.remoteUrl;
}

export function pluginEntries(
  plugin: PluginBoundary,
  installations: ReadonlyMap<Installation["id"], Installation>,
): readonly TuiEntry[] {
  const ownedSkills = plugin.installationIds
    .map((id) => installations.get(id))
    .filter((item): item is Installation => item !== undefined)
    .sort((left, right) => compare(left.skill.name, right.skill.name));
  const resources = plugin.resources
    .map((resource) => resource.location?.path)
    .filter((path): path is string => path !== undefined);
  const marketplace = plugin.marketplace;
  const boundary: TuiEntry = {
    key: `plugin:${plugin.id}`,
    rowKind: "plugin",
    name: pluginDisplayName(plugin),
    plugin: { kind: "boundary", skillCount: ownedSkills.length },
    rowName: terminalText(
      plugin.version
        ? plugin.pluginId + " · version " + plugin.version
        : plugin.pluginId,
    ),
    description: plugin.antigravity
      ? [
          plugin.antigravity.scope.kind,
          plugin.antigravity.source ?? "unknown source",
          plugin.availability.status,
          plugin.antigravity.root,
        ].join(" · ")
      : plugin.runtimeDefault
        ? `Agent-supplied Plugin with ${String(ownedSkills.length)} owned Skills and ${String(plugin.resources.length)} other known resources. ${
            marketplace
              ? `Marketplace ${marketplace.name} · ${marketplaceScopeLabel(marketplace)} · ${plugin.availability.status}.`
              : `Availability is ${plugin.availability.status}.`
          }`
        : `Custom Plugin with ${String(ownedSkills.length)} owned Skills and ${String(plugin.resources.length)} other known resources. Enter reviews complete removal. Press d for whole-Plugin disable or u for complete Update.`,
    exposedTo: [...plugin.exposedTo].sort(compare),
    paths: [...new Set(resources)],
    owner: plugin.adapterId ?? "plugin",
    note: [
      antigravityDetail(plugin.exposedTo)
        ? null
        : plugin.exposedTo.map(agentLabel).join(", "),
      plugin.antigravity
        ? plugin.antigravity.scope.kind + " · " + plugin.availability.status
        : plugin.runtimeDefault
          ? "agent default · protected"
          : "custom Plugin",
      !plugin.antigravity && plugin.availability.status === "disabled"
        ? plugin.availability.status
        : null,
    ]
      .filter((value): value is string => value !== null && value !== "")
      .join(" · "),
    showNoteInRow:
      plugin.antigravity !== undefined ||
      plugin.availability.status === "disabled",
    ...(plugin.runtimeDefault ? { selectable: false } : {}),
    target: plugin.runtimeDefault
      ? null
      : { kind: "plugin", pluginBoundaryId: plugin.id },
    availabilityTargets: plugin.runtimeDefault
      ? []
      : [{ kind: "plugin", pluginBoundaryId: plugin.id }],
  };
  const skillRows = ownedSkills.map((installation, index): TuiEntry => ({
    key: `plugin-skill:${plugin.id}:${installation.id}`,
    rowKind: "plugin-skill",
    treeBranch: index === ownedSkills.length - 1 ? "last" : "middle",
    name: installation.skill.name,
    description: installation.skill.description,
    exposedTo: [...installation.exposedTo].sort(compare),
    paths: [
      installation.location.path,
      ...(installation.removal.supplementalArtifacts ?? []).map(
        (artifact) => artifact.location.path,
      ),
    ],
    owner: plugin.pluginId,
    note: "owned Skill · view only",
    showNoteInRow: false,
    target: null,
    selectable: false,
  }));
  const rows = [boundary, ...skillRows];
  if (!plugin.antigravity) return rows;
  return rows.map((row) => ({
    ...row,
    name: terminalText(row.name),
    description:
      row.description === null ? null : terminalText(row.description),
    paths: row.paths.map(terminalText),
    owner: terminalText(row.owner),
  }));
}

function marketplaceScopeLabel(
  marketplace: NonNullable<PluginBoundary["marketplace"]>,
): string {
  const { scope } = marketplace;
  const label = marketplace.ownerScope ?? scope.kind;
  return scope.kind === "workspace" ? `${label} ${scope.workspacePath}` : label;
}

function pluginDisplayName(plugin: PluginBoundary): string {
  return plugin.version === null
    ? plugin.pluginId
    : `${plugin.pluginId}@${plugin.version}`;
}

/** Only worth a column when it departs from what the section already says. */
function entryNotes(
  logical: LogicalSkill | null,
  members: readonly Installation[],
): Pick<TuiEntry, "note" | "rowNote"> {
  const prefix = logical?.spansGroups ? ["spans groups"] : [];
  const exposures = members.flatMap((item) => item.harnessExposures);
  const hasAntigravity =
    antigravityDetail(exposures.map((item) => item.harnessId)) !== null;
  const statuses: string[] = [];
  const states = new Set(exposures.map((item) => item.status));
  if (states.size > 1 && (states.has("disabled") || hasAntigravity)) {
    for (const status of ["disabled", "enabled", "unresolved"] as const) {
      if (!states.has(status)) continue;
      const agents = [
        ...new Set(
          exposures
            .filter((item) => item.status === status)
            .map((item) => item.harnessId),
        ),
      ].sort(compare);
      statuses.push(
        `${status} in ${inventoryAgentLabels(agents, "detail").join(", ")}`,
      );
    }
  }
  const notes: string[] = [];
  if (
    members.some(
      (item) =>
        item.protection.git.kind === "protected" ||
        item.protection.system.kind === "system-skill" ||
        item.protection.filesystem.kind === "read-only",
    )
  )
    notes.push("protected");
  if (members.some((item) => item.status === "broken")) notes.push("broken");
  const rowNote =
    hasAntigravity && statuses.length
      ? [...prefix, ...notes, "mixed availability"].join(" · ")
      : undefined;
  const detail = [...prefix, ...statuses, ...notes];
  return {
    note: detail.length ? detail.join(" · ") : null,
    ...(rowNote ? { rowNote } : {}),
  };
}

function ownerLabel(members: readonly Installation[]): string {
  const first = members[0];
  if (first === undefined) return "unknown";
  return first.manager?.id ?? first.ownership.kind;
}

function memberCount(
  group: InstallationGroup,
  skills: readonly LogicalSkill[],
): number {
  return skills.filter((logical) => logical.groupId === group.id).length;
}

function sorted(entries: readonly TuiEntry[]): readonly TuiEntry[] {
  return [...entries].sort(
    (left, right) =>
      compare(left.name, right.name) || compare(left.key, right.key),
  );
}

/** Targets a selection expands to, collapsing a whole bundle into its Group. */
export function selectionTargets(
  sections: readonly TuiSection[],
  selected: ReadonlySet<string>,
): readonly RemovalTarget[] {
  const targets: RemovalTarget[] = [];
  for (const section of sections) {
    const chosen = section.entries.filter((entry) => selected.has(entry.key));
    if (chosen.length === 0) continue;
    if (
      section.target !== null &&
      chosen.length === section.entries.length &&
      section.entries.length > 0
    ) {
      targets.push(section.target);
      continue;
    }
    for (const entry of chosen) targets.push(...entryTargets(entry));
  }
  return targets;
}

/** Every Removal Target a row stands for; more than one for identical copies. */
export function entryTargets(entry: TuiEntry): readonly RemovalTarget[] {
  return entry.targets ?? (entry.target === null ? [] : [entry.target]);
}
