# doket

Install on Linux or macOS (x64 or arm64):

```bash
curl -fsSL https://doket.dev/install | bash
# or
npm install -g @lawsonoates/doket
```

The npm package requires install scripts and optional dependencies. Its
`postinstall` script verifies and installs the native executable so `doket`
starts directly. If you installed with `--ignore-scripts`, reinstall with
scripts enabled or use the standalone installer above.

## Upgrading

```bash
doket upgrade --check  # Compare versions without installing anything
doket upgrade          # Install the latest stable version
```

For versions without `upgrade`, rerun the original installation command once
after a release with this feature is available.

Standalone installs use GitHub Releases. Doket checks the archive's SHA-256
digest and runs the new executable's `--version` before replacing the old one.
If you installed outside `~/.local/bin`, set `DOKET_INSTALL` to the same
directory when upgrading.

Global npm installs use npm's `latest` version, which may lag behind GitHub
while a release awaits approval. Doket stages and tests the package before
switching. For a local dependency, use your project's package manager.

Upgrades refresh an installed Doket skill without forcing edits. Set
`DOKET_NO_SKILL=1` to skip that step. Doket checks for updates only on request.

## Agent skill

The shell installer adds the bundled skill to `~/.agents/skills/doket/`.
If your Claude Code config directory (`~/.claude` or `$CLAUDE_CONFIG_DIR`)
exists, it also installs a copy under `skills/doket/` there.
To skip this step, use `curl -fsSL https://doket.dev/install | DOKET_NO_SKILL=1 bash`.

After installing or upgrading with npm, run:

```bash
doket skill install
```

Rerunning the command updates copies Doket installed and preserves local edits.
Use `doket skill install --force` to replace edited copies. Linked skills are
left alone. For other agents, use `bunx skills add lawsonoates/doket`.

## Development

```bash
bun install
bun run check
bun run typecheck
bun run test
```

Build and test the standalone executable on Linux or macOS:

```bash
cd packages/app
bun run build
DOKET_BIN_PATH="$PWD/dist/doket-$(bun -p 'process.platform + "-" + process.arch')/bin/doket" bun test
```

The default build uses Bun 1.5.0's experimental [AOT compiler](https://bun.sh/docs/compiler/aot)
and `--trim`. Use `bun run build --no-aot --single` for the original JIT build.
See [benchmarks](BENCHMARKS.md) for timings and executable sizes.

To put the `doket` command on your PATH:

```bash
cd packages/app
bun link
bun link --global @doket/app
```

## Releasing

See [RELEASING.md](RELEASING.md).
