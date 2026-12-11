import { mutationPathKey } from "../model/paths.js";
import { installedAgentIds } from "../planning/add-agent.js";
import type {
  Installation,
  InstallationGroup,
  Inventory,
  LogicalSkill,
  PluginBoundary,
  RemovalTarget,
} from "../model/types.js";
import { agentLabel } from "./agent-label.js";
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
      note: entryNote(logical, members),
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
      note: entryNote(null, [item]),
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
        const parent: TuiEntry = {
          key,
          rowKind: "plugin",
          name: anchor.pluginId,
          description:
            "Enter expands the installed copies. Press u to review Update across agents.",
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
        const children = copies.flatMap((copy) => {
          const scopeLabel = marketplaceScopeLabel(copy.marketplace!);
          const [boundary, ...skills] = pluginEntries(copy, installations);
          const enabled = copy.availability.status !== "disabled";
          return [
            {
              ...boundary!,
              parentKey: key,
              name: `  ${copy.exposedTo.map(agentLabel).join(", ")} · ${copy.version ?? "unknown version"} · ${scopeLabel} · ${copy.availability.status}`,
              target: enabled ? boundary!.target : null,
              availabilityTargets: enabled
                ? (boundary!.availabilityTargets ?? [])
                : [],
              updateTarget: {
                kind: "plugin" as const,
                pluginBoundaryId: copy.id,
              },
            },
            ...skills.map((skill) => ({ ...skill, parentKey: key })),
          ];
        });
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
      detail: `Plugin marketplace · ${id}`,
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
        .flatMap((plugin) => pluginEntries(plugin, installations)),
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
  if (systemPlugins !== null) sections.push(systemPlugins);

  return sections;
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
  if (
    exposedTo.includes("antigravity") &&
    exposedTo.includes("antigravity-cli") &&
    members
      .filter((item) => item.exposedTo.some(isAntigravityAgent))
      .every(hasSharedAntigravityDestination)
  ) {
    return {
      exposedTo,
      rowAgentLabels: exposedTo.filter((agent) => agent !== "antigravity-cli"),
    };
  }
  return { exposedTo };
}

function isAntigravityAgent(agent: string): boolean {
  return agent === "antigravity" || agent === "antigravity-cli";
}

function hasSharedAntigravityDestination(installation: Installation): boolean {
  const registry = installation.agentDestinations;
  if (
    installation.status !== "active" ||
    installation.removal.primaryArtifactPresent === false ||
    !installation.exposedTo.includes("antigravity") ||
    !installation.exposedTo.includes("antigravity-cli") ||
    registry === undefined
  )
    return false;

  const candidates = registry.filter(({ agents }) =>
    agents.some(isAntigravityAgent),
  );
  const [shared] = candidates;
  if (
    candidates.length !== 1 ||
    !shared?.agents.includes("antigravity") ||
    !shared.agents.includes("antigravity-cli")
  )
    return false;

  const presentPaths = [
    mutationPathKey(installation.location.path),
    ...(installation.removal.supplementalArtifacts ?? []).map(({ location }) =>
      mutationPathKey(location.path),
    ),
  ];
  const currentPaths = new Set(
    registry.map(({ path }) => mutationPathKey(path)),
  );
  // Legacy paths can contribute exposures but are absent from the current
  // registry. Keep both labels if a present path cannot be accounted for.
  return (
    presentPaths.includes(mutationPathKey(shared.path)) &&
    presentPaths.every((path) => currentPaths.has(path)) &&
    installedAgentIds(installation).has("antigravity-cli")
  );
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
      note: entryNote(null, members),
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
    description: plugin.runtimeDefault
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
      plugin.exposedTo.map(agentLabel).join(", "),
      plugin.runtimeDefault ? "agent default · protected" : "custom Plugin",
    ]
      .filter((value): value is string => value !== null && value !== "")
      .join(" · "),
    showNoteInRow: false,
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
  return [boundary, ...skillRows];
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
function entryNote(
  logical: LogicalSkill | null,
  members: readonly Installation[],
): string | null {
  const notes: string[] = [];
  if (logical?.spansGroups === true) notes.push("spans groups");
  const exposures = members.flatMap((item) => item.harnessExposures);
  const disabled = [
    ...new Set(
      exposures
        .filter((exposure) => exposure.status === "disabled")
        .map((exposure) => exposure.harnessId),
    ),
  ].sort(compare);
  const enabled = [
    ...new Set(
      exposures
        .filter((exposure) => exposure.status === "enabled")
        .map((exposure) => exposure.harnessId),
    ),
  ].sort(compare);
  const unresolved = [
    ...new Set(
      exposures
        .filter((exposure) => exposure.status === "unresolved")
        .map((exposure) => exposure.harnessId),
    ),
  ].sort(compare);
  if (disabled.length > 0 && enabled.length + unresolved.length > 0) {
    notes.push(`disabled in ${disabled.map(agentLabel).join(", ")}`);
    if (enabled.length > 0)
      notes.push(`enabled in ${enabled.map(agentLabel).join(", ")}`);
    if (unresolved.length > 0)
      notes.push(`unresolved in ${unresolved.map(agentLabel).join(", ")}`);
  }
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
  return notes.length === 0 ? null : notes.join(" · ");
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

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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
