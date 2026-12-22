import type { DisabledEntry } from "../disabled-storage/types.js";
import {
  offlineInventoryRunner,
  type CatalogDestinationOptions,
} from "../inventory/catalog-destination.js";
import type { InventoryCommandRunner } from "../inventory/types.js";
import type { Inventory } from "../model/types.js";
import type { Catalog } from "./document.js";
import {
  previewCatalogImport,
  type CatalogImportAssignment,
} from "./import.js";

export interface CatalogPreviewDependencies extends CatalogDestinationOptions {
  scan(workspace: string, runner: InventoryCommandRunner): Promise<Inventory>;
  listDisabled(): Promise<readonly DisabledEntry[]>;
}

/** Keep the validated requests stable. Read fresh destination evidence on every review. */
export function createCatalogPreview(
  catalog: Catalog,
  deps: CatalogPreviewDependencies,
) {
  const { environment, executablePresent } = deps;
  const runner = offlineInventoryRunner(deps.runner);
  const workspace = environment.workspaceDirectory;
  return {
    catalog,
    workspace,
    async preview(
      selected: readonly CatalogImportAssignment[],
      replace = false,
    ) {
      const inventory = await deps.scan(workspace, runner);
      const plan = await previewCatalogImport(catalog, selected, {
        environment,
        replace,
        inventory,
        runner,
        entries: await deps.listDisabled(),
        executablePresent,
      });
      return { inventory, plan };
    },
  };
}
