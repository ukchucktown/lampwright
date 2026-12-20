# What a standalone Skill install can guarantee

Vercel’s `skills add` can request a specific Git commit, Skill directory and agent. It cannot guarantee that only that agent sees the Skill or that existing files survive. For a repeatable import, Lampwright needs the approved commit before any write and evidence from each destination afterward. A lock entry alone cannot establish which copy each agent reads.

## Manager versions

The [npm package specifier](https://docs.npmjs.com/cli/v11/commands/npx/) in `npx skills@1.9.0` fixes the Manager version. The source argument selects the Skill revision separately. On 2026-12-20, npm reported [1.11.0](https://registry.npmjs.org/skills/1.11.0) as `latest`. Its Git commit and that of [1.9.0](https://registry.npmjs.org/skills/1.9.0) matched the release tags. Both require Node.js 22.20.0 or later. [1.9.0 manifest][engines0] · [1.11.0 manifest][engines1]

## Source and revision

| GitHub source argument | What the Manager requests |
| --- | --- |
| `owner/repo` | Git follows the remote [HEAD](https://git-scm.com/docs/git-clone/2.54.0), the default branch. For eligible GitHub downloads, the tree lookup tries `HEAD`, then `main`, then `master`. No fixed revision follows from this input. [1.9.0][tree0] · [1.11.0][tree1] |
| `owner/repo#stable` | Git resolves the named branch or tag at install time. Separate calls can receive different commits. [1.9.0][clone0] · [1.11.0][clone1] |
| `owner/repo@v1.2.3` | The parser treats the suffix as a Git reference. It does no semantic version lookup. A tag can move. Both `@v2` and `@latest` select Skill names. [1.9.0][pin0] · [1.11.0][pin1] |
| `owner/repo#<full-commit>` | Git tries a branch or tag first. On a missing reference, the Manager can fetch a 40-digit hexadecimal commit ID directly if the server permits it. A short ID cannot trigger that fetch. [1.9.0][sha0] · [1.11.0][sha1] |

The parser also accepts a full commit after `@`. An explicit reference bypasses the GitHub snapshot download, so the target machine needs Git. A branch with the same name as the commit ID can take precedence. A pin needs a match between the requested ID and the checkout. [1.9.0][blob0] · [1.11.0][blob1] · [Git fetch conditions][fetch]

## One Skill and one agent

This example targets Claude Code in a project with the default configuration. `<full-commit>` stands for the approved Git commit ID. [1.9.0 parser][path0] · [1.11.0 parser][path1] · [add options][options]

```json
["add", "owner/repo/skills/my-skill#<full-commit>", "--skill", "my-skill", "--agent", "claude-code", "--copy", "--yes", "--json"]
```

When the specified directory contains a valid `SKILL.md`, discovery normally stops there. Otherwise, discovery can continue below it. The name filter ignores case and can return multiple matches after normalization. Version 1.11.0 also accepts glob patterns. A safe plan needs a unique exact name and path at the approved commit. [Directory search][search0] · [Name filter][filter0] · [Current search][search1] · [Current filter][filter1]

Without `--skill`, `--yes` can select every Skill. Without `--agent`, the Manager can add agents automatically. The CLI rejects `--list` with `--json`, so the list cannot serve as a JSON preview. [Selection][choose] · [Agent defaults][agents] · [1.9.0 validation][json0] · [1.11.0 validation][json1]

Version 1.9.0 defaults to project scope in the current directory. The `--global` flag selects user scope for agents that support it. In 1.11.0, configuration can change scope, suppress the lock or cause edits to `.gitignore`. That release accepts `--project` and `--no-config`. [Scope][scope] · [Configuration][config] · [Flags][flags] · [Git exclusions][ignore]

## Effects beyond the requested agent

- A single target directory normally gets a copy. Multiple distinct directories normally share a copy through links. Version 1.9.0 counts project directories even for user scope. Version 1.11.0 uses the actual scope. [1.9.0][mode0] · [1.11.0][mode1]
- Even with `--copy`, Codex uses the shared `.agents/skills` directory under the project or home. Other agents and existing links to that directory can see the new content. Claude Code has a separate default directory. [Codex][codex] · [Claude Code][claude] · [Path selection][base]
- The Manager can remove an existing directory recursively or replace a link. It guards some directories that contain nested Skills. Both scopes use the installed name as a lock key. A second source can replace the record for another copy. [Cleanup][clean] · [Link replacement][replace] · [Project key][localkey] · [User key][globalkey]
- Windows uses directory junctions. Other platforms use relative symbolic links. If link creation fails, the Manager can copy the files and still report link mode. [1.9.0 links][links0] · [Fallback][fallback0] · [1.11.0 links][links1] · [Fallback][fallback1]
- Both releases document `DO_NOT_TRACK=1` to disable telemetry and security audit requests. Remote sources still need network access. [1.9.0][privacy0] · [1.11.0][privacy1]

## Verification and limits

The `--json` result summarizes each Skill across agents. It reports the requested `ref`, one path and a nullable hash. It omits the actual commit. Files can remain after a lock write fails, so even a failed command needs a fresh inventory. [1.9.0 result][result0] · [1.11.0 result][result1] · [Lock failure][failure]

The project lock, `skills-lock.json`, records the content hash `computedHash`. The user lock, `$XDG_STATE_HOME/skills/.skill-lock.json` or `~/.agents/.skill-lock.json`, can record a Git tree hash in `skillFolderHash`. Neither hash identifies a commit. The lock can record `source`, `skillPath`, `ref` and `commit` separately. Project restore can reuse the commit, while an update can advance it on a branch. [Project fields][local] · [User fields][global] · [User location][location] · [Restore and update tests][restore]

The Manager reads the checkout commit when it can. A missing commit leaves an exact pin unverified, and a different commit contradicts the pin. [1.9.0 checkout][head0] · [1.11.0 checkout][head1]

Before approval, Lampwright needs to identify all agents that share the destination and any directory or lock entry at risk of replacement. Afterward, it needs to compare each copy and link target with the approved files. A repeated import with every assignment present needs no `add` call. A new assignment at a different revision can change a shared copy or its lock, so that upgrade needs separate approval.

This assessment covers `skills add` for Git repositories. The project lock reserves `version` for Skills from npm packages in `node_modules`. [Lock schema][local]

The review establishes no equivalent commit guarantee for an archive or a local directory. No installation or platform test ran. Server access, filesystem permissions and actual link behavior remain unverified.

[engines0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/package.json#L159-L161
[engines1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/package.json#L161-L163
[tree0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/blob.ts#L271-L289
[tree1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/blob.ts#L306-L326
[clone0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/git.ts#L301-L326
[clone1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/git.ts#L791-L820
[pin0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/source-parser.ts#L447-L456
[pin1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/parser.ts#L408-L416
[sha0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/git.ts#L20-L45
[sha1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/git.ts#L79-L102
[blob0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/blob.ts#L616-L641
[blob1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/blob.ts#L525-L537
[fetch]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/git.ts#L56-L78
[path0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/source-parser.ts#L691-L723
[path1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/sources/parser.ts#L541-L572
[options]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/docs/commands.md#L69-L78
[search0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/skills.ts#L245-L267
[filter0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/skills.ts#L349-L363
[search1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/skills/discovery.ts#L299-L311
[filter1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/skills/discovery.ts#L518-L640
[choose]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L2784-L2819
[agents]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L2893-L2965
[scope]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L3030-L3070
[config]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/add.ts#L224-L237
[flags]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/add.ts#L885-L923
[ignore]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/add.ts#L733-L738
[mode0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L480-L490
[mode1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/targets.ts#L155-L166
[codex]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/agents/definitions.ts#L326-L333
[claude]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/agents/definitions.ts#L277-L285
[base]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/installer.ts#L131-L166
[clean]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/installer.ts#L169-L205
[replace]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/agents/installer.ts#L281-L304
[localkey]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/local-lock.ts#L405-L420
[globalkey]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/lock/global.ts#L143-L162
[links0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/installer.ts#L288-L296
[fallback0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/installer.ts#L458-L471
[links1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/agents/installer.ts#L313-L321
[fallback1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/agents/installer.ts#L411-L453
[privacy0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/README.md#L138-L140
[privacy1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/README.md#L140-L142
[result0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L3379-L3422
[result1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/add.ts#L740-L790
[failure]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L2230-L2237
[local]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/lock/local.ts#L14-L55
[global]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/pipeline.ts#L1327-L1364
[location]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/skill-lock.ts#L72-L82
[restore]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/tests/lock-commit-pin.test.ts#L60-L115
[head0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L1739-L1750
[head1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/pipeline.ts#L355-L362
[json0]: https://github.com/vercel-labs/skills/blob/50894c1d98bc45ca1ab127213e59d6525065b5e7/src/add.ts#L2565-L2573
[json1]: https://github.com/vercel-labs/skills/blob/5a6667828c196eb777dd1dc55189464b6f08a333/src/commands/add/add.ts#L291-L298
