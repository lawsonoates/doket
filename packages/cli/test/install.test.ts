import { afterEach, beforeEach, expect } from "bun:test";
import { Effect } from "effect";
import manifest from "../package.json";
import { check, fs, path, temporary } from "./fixtures.ts";

const runtime = Bun.which("node") ?? process.execPath;
const platform = `doket-${process.platform}-${process.arch}`;
const version = `doket v${manifest.version}`;
const script = `#!/bin/sh\necho "${version}"\n`;
let root: string;
let entry: string;
let native: string;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      root = yield* temporary;
      entry = path.join(root, "bin/doket");
      const dir = path.join(root, "node_modules", platform);
      native = path.join(dir, "bin/doket");
      yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
      yield* fs.makeDirectory(path.dirname(native), { recursive: true });
      yield* fs.copyFile(
        path.join(import.meta.dir, "../npm/placeholder.sh"),
        entry,
      );
      yield* fs.copyFile(
        path.join(import.meta.dir, "../npm/postinstall.cjs"),
        path.join(root, "postinstall.cjs"),
      );

      for (const folder of [root, dir]) {
        yield* fs.writeFileString(
          path.join(folder, "package.json"),
          JSON.stringify({ version: manifest.version }),
        );
      }
    }),
  ),
);

afterEach(() =>
  Effect.runPromise(fs.remove(root, { recursive: true, force: true })),
);

const install = () =>
  Bun.spawnSync([runtime, "postinstall.cjs"], { cwd: root });

check(
  "skipping postinstall reports how to reinstall instead of running Doket",
  function* () {
    yield* fs.writeFileString(native, script, { mode: 0o755 });

    const result = Bun.spawnSync([entry, "--version"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toContain("postinstall");
    expect(result.stderr.toString()).toContain("Reinstall @lawsonoates/doket");
  },
);

check(
  "postinstall links the verified binary for direct execution without Node",
  function* () {
    const binary = process.env.DOKET_BIN_PATH;

    if (binary) {
      const source = yield* fs.realPath(binary);
      yield* fs
        .link(source, native)
        .pipe(Effect.catch(() => fs.copyFile(source, native)));
    } else {
      yield* fs.writeFileString(native, script, { mode: 0o755 });
    }

    expect(install().exitCode).toBe(0);
    expect((yield* fs.stat(entry)).ino).toEqual((yield* fs.stat(native)).ino);

    const direct = Bun.spawnSync([entry, "--version"], {
      env: { ...process.env, PATH: root },
    });

    expect(direct.exitCode).toBe(0);
    expect(direct.stdout.toString().trim()).toBe(version);
  },
);

check(
  "postinstall copies a non-executable file without changing the package store",
  function* () {
    yield* fs.writeFileString(native, script, { mode: 0o644 });
    expect(install().exitCode).toBe(0);
    expect((yield* fs.stat(native)).mode & 0o111).toBe(0);
    expect(Bun.spawnSync([entry, "--version"]).exitCode).toBe(0);
  },
);

check(
  "postinstall preserves the placeholder on a missing or mismatched binary",
  function* () {
    const placeholder = yield* fs.readFileString(entry);
    expect(install().exitCode).toBe(1);
    yield* fs.writeFileString(native, "#!/bin/sh\necho wrong\n", {
      mode: 0o755,
    });
    expect(install().stderr.toString()).toContain("failed verification");
    yield* fs.writeFileString(native, script);
    yield* fs.writeFileString(
      path.join(root, "node_modules", platform, "package.json"),
      JSON.stringify({ version: "0.0.0" }),
    );
    expect(install().exitCode).toBe(1);
    expect(yield* fs.readFileString(entry)).toBe(placeholder);
    expect(yield* fs.readDirectory(path.dirname(entry))).toEqual(["doket"]);
  },
);
