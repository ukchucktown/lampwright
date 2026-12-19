import { stringifyModel } from "../model/json.js";
import { compareText } from "../model/order.js";
import type { Inventory, RemovalTarget } from "../model/types.js";
import type { UpdateTarget } from "../update/types.js";

export function resolveTarget<T extends RemovalTarget | UpdateTarget>(
  inventory: Inventory,
  target: T,
  notFound: (target: T) => Error,
) {
  if (target.kind === "marketplace") throw notFound(target);
  const plugin =
    target.kind === "plugin" || target.kind === "marketplace-plugin"
      ? inventory.plugins.find((item) => item.id === target.pluginBoundaryId)
      : null;
  const ids =
    target.kind === "installation"
      ? [target.installationId]
      : target.kind === "logical-skill"
        ? inventory.logicalSkills.find(
            (item) => item.id === target.logicalSkillId,
          )?.installationIds
        : target.kind === "source-group"
          ? inventory.groups.find((item) => item.id === target.groupId)
              ?.installationIds
          : plugin?.installationIds;
  if (!ids) throw notFound(target);
  const installations = ids.map((id) => {
    const found = inventory.installations.find((item) => item.id === id);
    if (!found) throw notFound(target);
    return found;
  });
  return { target, installations, plugin: plugin ?? null };
}

export function deduplicateAndSort<Value>(
  values: readonly Value[],
  key: (value: Value) => string = (value) => stringifyModel(value, 0),
): Value[] {
  return [...new Map(values.map((value) => [key(value), value])).entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, value]) => value);
}

export function stronglyConnectedComponents<Value extends string>(
  values: readonly Value[],
  edges: ReadonlyMap<Value, ReadonlySet<Value>>,
): Value[][] {
  let nextIndex = 0;
  const indexes = new Map<Value, number>();
  const lowLinks = new Map<Value, number>();
  const stack: Value[] = [];
  const onStack = new Set<Value>();
  const result: Value[][] = [];
  const visit = (value: Value): void => {
    indexes.set(value, nextIndex);
    lowLinks.set(value, nextIndex);
    nextIndex += 1;
    stack.push(value);
    onStack.add(value);
    for (const edge of [...(edges.get(value) ?? [])].sort(compareText)) {
      if (!indexes.has(edge)) {
        visit(edge);
        lowLinks.set(
          value,
          Math.min(lowLinks.get(value)!, lowLinks.get(edge)!),
        );
      } else if (onStack.has(edge)) {
        lowLinks.set(value, Math.min(lowLinks.get(value)!, indexes.get(edge)!));
      }
    }
    if (lowLinks.get(value) !== indexes.get(value)) return;
    const component: Value[] = [];
    let member: Value | undefined;
    do {
      member = stack.pop();
      if (member !== undefined) {
        onStack.delete(member);
        component.push(member);
      }
    } while (member !== value);
    result.push(component.sort(compareText));
  };
  for (const value of [...values].sort(compareText))
    if (!indexes.has(value)) visit(value);
  return result;
}
