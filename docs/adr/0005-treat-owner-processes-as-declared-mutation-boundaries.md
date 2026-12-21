# Treat Owner processes as declared mutation boundaries

`lampwright` will constrain every process invocation it constructs to a
validated executable and argument array, use no shell, and authorize an Owner
operation only after a fresh plan confirms every declared remove-path and
modify-path effect remains outside Git and System Skill protection. Ephemeral
`npx` acquisition runs from Lampwright-owned local state with an isolated npm
cache, never from the user's project, and uses the exact approved package
version. Direct and ephemeral Owner invocations receive Lampwright-owned
`DO_NOT_TRACK=1` and `DISABLE_TELEMETRY=1` values so supported managers do not
transmit removal metadata; Adapters cannot supply or override process
environment values.
When an Owner's current-directory detection could expand the operation beyond
declared effects, the invocation runs from a fresh temporary directory instead
of the user's project.

Node.js does not expose a filesystem sandbox that can confine an arbitrary
child process portably across macOS, Linux, and Windows. Operating-system
facilities such as sandbox-exec profiles, namespaces, containers, restricted
tokens, and job objects have different guarantees and availability. Requiring
one would either make the supported platforms unequal or create a second,
privileged execution system.

The declared effect set is therefore the safety and audit boundary for a
trusted Owner lifecycle operation, not a claim that Lampwright can mediate
every system call made by that Owner. Execution passes only the reviewed
invocation, performs no direct mutation outside Quarantine or an exact
declarative record action, rescans live Inventory after the process exits, and
reports verification failures rather than claiming success. An Adapter must
not under-declare known effects; such an Adapter is incorrect and its exact
content hash must be trusted again after correction.

This limitation does not weaken Lampwright-owned mutations. Quarantine and record
cleanup remain bound to exact planned paths, hashes, records, and fresh Git
protection. `--force` never expands the effect set, approves Adapter or package
trust, or bypasses project and System Skill protection.

Add agent has its own local mutation boundary. For an active canonical Skill
that the Vercel Manager owns, an explicit Add agent plan authorizes a link at
each selected Manager destination and the missing directories that contain it.
Lampwright keeps the Manager record and the Skill content intact. A direct
link avoids the source refresh and collateral writes of a Manager reinstall.

## Catalog Skill installation

Vercel’s `skills add` can replace an occupied directory or a lock record.
For a new Skill, Lampwright runs the Manager in a private temporary
workspace with its own home, state and cache. The invocation names the
approved GitHub repository, directory, resolved commit, Skill and agents.
It uses copy mode and disables telemetry. On Windows, Lampwright can run
the known npm entry point through Node instead of a command shell.

Lampwright accepts installed versions `1.9.0` and `1.11.0`. The latter
needs explicit configuration isolation and project scope. The temporary
package uses the built-in Adapter version. Other versions need separate
verification before they can join the supported list.

The Manager must produce the requested content and one matching lock
record. Lampwright checks the name, directory and checkout commit, rejects
links and special files, and compares copies. Each tree has a budget of
4,096 entries, 32 path components and 64 MiB. Lampwright then rechecks
the plan and creates only missing destinations. It preserves unrelated
lock records and checks Git protection for the replacement file and
temporary path. A final scan must confirm ownership, scope and readers.

These checks limit the changes Lampwright makes. They cannot confine a
malicious Manager. Publication across directories and the lock is not one
atomic operation. A failure can leave files behind. Report the partial
result and rescan before further work.
