# doket

Install on Linux or macOS (x64 or arm64):

```bash
curl -fsSL https://doket.dev/install | bash
# or
npm install -g @lawsonoates/doket
```

Install the agent skill:

```bash
bunx skills add lawsonoates/doket
```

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
