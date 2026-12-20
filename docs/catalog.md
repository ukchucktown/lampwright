# Catalog export and import

The approved [Catalog specification](https://github.com/ukchucktown/lampwright/issues/292) defines the behavior for this feature. It supersedes the earlier proposal in this file. The [implementation plan](./catalog-implementation-plan.md) links the work and verification criteria for delivery as one feature.

The first release targets Claude Code, Codex and Antigravity. Vercel’s `skills` CLI manages standalone Skills. A Skill can have both universal and individual targets.

- **Export** starts from local Inventory. Save all eligible items or a selection of assignments in a YAML Catalog. Enabled and disabled state stays on each machine.
- **Import** starts from the Catalog. In an interactive terminal, `lampwright import team.yaml` will open the two-pane browser with nothing checked. Ctrl+A selects eligible assignments. Enter opens a review. Only explicit confirmation can start installation.

The commands above describe the intended behavior. Follow the [feature issue](https://github.com/ukchucktown/lampwright/issues/292) for implementation status and the [decision map](https://github.com/ukchucktown/lampwright/issues/278) for background.
