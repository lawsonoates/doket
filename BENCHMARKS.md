# Doket: Bun AOT, bytecode and trimming

Doket `d6de0bc` used Bun's standalone executable with the JIT.
The new default combines [Bun's experimental AOT compiler](https://bun.sh/docs/compiler/aot) and `--trim`.
Bun rejects `--aot --bytecode` because AOT emits machine code. `--trim` works
with both modes. The bytecode builds use `format: "esm"` because Bun's default
CommonJS bytecode build failed on `import.meta` at startup.

Builds with `--bench` target the host and go into `packages/app/out/<variant>/`,
leaving the standard release output in `dist/` intact. All Bun builds use
Bun 1.5.0 and Effect 4.1.5 with the same source, minification and autoload settings.
The Blood binary is the previous Blood 0.0.23 release build, timed again here.

## Median time in milliseconds

| Command                    |     Bun | Bun + trim | Bytecode | Bytecode + trim |    AOT | AOT + trim | Blood |
| -------------------------- | ------: | ---------: | -------: | --------------: | -----: | ---------: | ----: |
| `path`                     |  60.537 |     65.513 |   26.506 |          27.090 | 15.319 |     16.448 | 1.095 |
| `path ENG-100`             |  60.787 |     61.152 |   26.832 |          26.603 | 15.281 |     15.914 | 1.038 |
| `path ENG-100 note-000.md` |  59.356 |     59.803 |   26.320 |          26.432 | 14.853 |     15.289 | 1.015 |
| `ls`                       | 130.089 |    129.999 |   97.341 |          97.652 | 59.005 |     59.510 | 1.219 |
| `ls --json`                | 172.167 |    168.002 |  129.197 |         131.598 | 70.622 |     70.334 | 1.523 |
| `ls ENG-100`               | 101.545 |    101.480 |   69.059 |          70.804 | 42.274 |     42.352 | 1.282 |
| `ls ENG-100 --json`        | 103.952 |    104.115 |   69.427 |          70.958 | 42.485 |     42.557 | 1.383 |
| `new ENG-1 notes.md`       |  58.079 |     58.776 |   24.916 |          25.145 | 14.744 |     15.221 | 1.082 |
| `add ENG-1 input.bin`      |  59.626 |     59.859 |   25.920 |          25.887 | 15.465 |     15.924 | 1.749 |

## Uncompressed executable sizes

| Build        |       Bytes | With `--trim` |
| ------------ | ----------: | ------------: |
| Bun          | 161,421,840 |    89,062,864 |
| Bun bytecode | 164,760,080 |    92,401,104 |
| Bun AOT      |  85,662,672 |    73,856,528 |
| Blood        |     833,880 |           N/A |

Trimming AOT saved 11.8 MB (13.8%). Untrimmed AOT had the lowest median
of the Bun builds for eight of nine commands. The one exception, `ls --json`,
differed by under 0.3 ms.

## Method

Linux x86-64, Intel Core i3-7100. Each number is the median wall time of 30
fresh processes after two warmups per binary and command. The harness rotates
the starting build and reverses direction after each cycle. Timings include startup, output capture and
exit. Fixtures, validation and cleanup are outside the timer. File caches remain
warm, and machine load can vary between runs.

The temporary store has 500 issues and 500 files in ENG-100. Each write starts
with ENG-1 absent. The `add` input is a deterministic 1 MiB binary file.
Every invocation must exit successfully, leave stderr empty and match exact
stdout. The harness also checks written bytes, link counts and source preservation.

## Reproduce on Linux x64

From this worktree's root:

```sh
bun install --frozen-lockfile --filter @doket/app
cd packages/app
bun run build --bench --no-aot
bun run build --bench --no-aot --trim
bun run build --bench --bytecode
bun run build --bench --bytecode --trim
bun run build --bench --no-trim
bun run build --bench
bin=doket-linux-x64/bin/doket
python3 bench.py out/jit/$bin out/aot/$bin ../../../glowing-squid/packages/app/doket \
  --trim out/jit-trim/$bin --bytecode out/bytecode/$bin \
  --bytecode-trim out/bytecode-trim/$bin --aot-trim out/aot-trim/$bin --runs 30
```

The third path points to the sibling Blood worktree. Omit it for Bun builds
only, or supply another Blood binary. To run Doket's CLI suite against all
six Bun builds from `packages/app`:

```sh
for dir in out/{jit,jit-trim,bytecode,bytecode-trim,aot,aot-trim}; do
  DOKET_BIN_PATH="$PWD/$dir/doket-linux-x64/bin/doket" bun test
done
```
