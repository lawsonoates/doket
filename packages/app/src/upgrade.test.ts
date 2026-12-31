import { afterEach, beforeEach, expect, test } from "bun:test";
import { ConfigProvider, Console, Effect, FileSystem, Path } from "effect";
import manifest from "../package.json";
import { check, fs, path, temporary } from "../test/fixtures.ts";
import { upgrade } from "./upgrade.ts";

type Environment = {
  HOME: string;
  DOKET_INSTALL?: string;
  DOKET_NO_SKILL?: string;
};

const platform = `doket-${process.platform}-${process.arch}`;
const next = "99.0.0";

const script = `#!/bin/sh
case "$1" in
  --version) echo "doket v${next}" ;;
  skill) echo "ran $*" ;;
  *) exit 2 ;;
esac
`;

const archive = await new Bun.Archive(
  { doket: script },
  { compress: "gzip" },
).bytes();

const digest = `sha256:${Bun.SHA256.hash(archive, "hex")}`;
const original = "previous executable";
let home: string;
let binary: string;
let calls: string[];
let logs: string[];
let env: Environment;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      home = yield* temporary;
      env = { HOME: home };
      binary = path.join(home, ".local/bin/doket");
      yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
      yield* fs.writeFileString(binary, original);
      calls = [];
      logs = [];
    }),
  ),
);

afterEach(() =>
  Effect.runPromise(fs.remove(home, { force: true, recursive: true })),
);

const github =
  (tag = `v${next}`, checksum = digest) =>
  (url: string) => {
    calls.push(url);

    if (url.endsWith("/latest")) {
      return Promise.resolve(
        Response.json({
          tag_name: tag,
          assets: [{ name: `${platform}.tar.gz`, digest: checksum }],
        }),
      );
    }

    return Promise.resolve(new Response(archive));
  };

const run = Effect.fnUntraced(function* (
  options: Partial<Parameters<typeof upgrade>[0]> = {},
  filesystem: FileSystem.FileSystem = fs,
) {
  const terminal = yield* Console.Console;
  yield* upgrade({
    check: false,
    binary,
    request: github(),
    ...options,
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, filesystem),
    Effect.provideService(Path.Path, path),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(env),
    ),
    Effect.provideService(Console.Console, {
      ...terminal,
      log: (message) => logs.push(String(message)),
    }),
  );
});

check("check fetches metadata only and reports both versions", function* () {
  yield* run({ check: true });
  expect(calls).toEqual([
    "https://api.github.com/repos/lawsonoates/doket/releases/latest",
  ]);
  expect(logs.join()).toContain(`v${manifest.version} → v${next}`);
  expect(yield* fs.readFileString(binary)).toBe(original);
  expect(yield* fs.readDirectory(path.dirname(binary))).toEqual(["doket"]);
});

test.each([manifest.version, "0.0.0"])(
  "does not reinstall or downgrade to %s",
  async (tag) => {
    await Effect.runPromise(run({ request: github(`v${tag}`) }));
    expect(calls).toHaveLength(1);
    expect(logs.join()).toContain("up to date");
    expect(await Effect.runPromise(fs.readFileString(binary))).toBe(original);
  },
);

check(
  "installs the verified platform executable and refreshes an installed skill",
  function* () {
    const dir = path.join(home, ".agents/skills/doket");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, ".doket"), "managed");
    yield* run();
    expect(calls[1]).toBe(
      `https://github.com/lawsonoates/doket/releases/download/v${next}/${platform}.tar.gz`,
    );
    expect(yield* fs.readFileString(binary)).toBe(script);
    expect(logs).toContain("ran skill install");
    expect(yield* fs.readDirectory(path.dirname(binary))).toEqual(["doket"]);
  },
);

check("only replaces a custom standalone path when configured", function* () {
  binary = path.join(home, "doket");
  yield* fs.writeFileString(binary, original);
  expect((yield* Effect.flip(run())).message).toContain("Refusing to replace");
  expect(yield* fs.readFileString(binary)).toBe(original);
  env.DOKET_INSTALL = home;
  yield* run();
  expect(yield* fs.readFileString(binary)).toBe(script);
  expect(logs).toHaveLength(1);
});

check(
  "DOKET_NO_SKILL skips skill updates and preserves project files",
  function* () {
    env.DOKET_NO_SKILL = "1";
    const dir = path.join(home, ".agents/skills/doket");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, ".doket"), "managed");
    const project = path.join(home, "Documents/issue-files/ENG-1");
    yield* fs.makeDirectory(project, { recursive: true });
    const draft = path.join(project, "draft.md");
    yield* fs.writeFileString(draft, "keep me");
    yield* run();
    expect(yield* fs.readFileString(binary)).toBe(script);
    expect(logs).toHaveLength(1);
    expect(yield* fs.readFileString(draft)).toBe("keep me");
  },
);

check(
  "leaves the original in place on release, integrity or smoke-test failure",
  function* () {
    const failure = (request: ReturnType<typeof github>) =>
      run({ request }).pipe(
        Effect.flip,
        Effect.map((err) => err.message),
      );

    expect(
      yield* failure(() =>
        Promise.resolve(new Response(null, { status: 503 })),
      ),
    ).toContain("503");
    expect(yield* failure(github("v99.0.0-rc.1"))).toContain("Invalid release");
    expect(yield* failure(github(undefined, ""))).toContain("Missing release");
    expect(
      yield* failure(github(undefined, `sha256:${"0".repeat(64)}`)),
    ).toContain("Checksum mismatch");
    expect(yield* failure(github("v99.1.0"))).toContain("did not report");
    expect(yield* fs.readFileString(binary)).toBe(original);
    expect(yield* fs.readDirectory(path.dirname(binary))).toEqual(["doket"]);
  },
);

check(
  "checks the native dependency and rolls back a failed global npm swap",
  function* () {
    const root = path.join(home, "lib/node_modules");
    const dir = "@lawsonoates/doket";
    const native = `${dir}/node_modules/${platform}/bin/doket`;
    binary = path.join(root, native);
    yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
    yield* fs.writeFileString(binary, original);
    const npm = path.join(home, "npm");

    const request = (url: string) => {
      calls.push(url);

      return Promise.resolve(Response.json({ version: next }));
    };

    yield* run({ request, npm, check: true });
    expect(calls).toEqual([
      "https://registry.npmjs.org/@lawsonoates%2Fdoket/latest",
    ]);

    const fixture = `#!/bin/sh
set -eu
base=$(dirname "$0")
if [ "$1" = root ]; then echo "$base/lib/node_modules"; exit; fi
[ "$1 $2 $3" = "install --global --prefix" ]
[ "$4" != "$base" ]
[ "$5" = "--ignore-scripts" ]
`;

    yield* fs.writeFileString(npm, fixture, { mode: 0o755 });

    const local = yield* Effect.flip(
      run({ request, npm, binary: path.join(home, "node_modules", native) }),
    );

    expect(local.message).toContain("not a global npm install");
    expect((yield* Effect.flip(run({ request, npm })))._tag).toBe(
      "UpgradeFailed",
    );
    expect(yield* fs.readFileString(binary)).toBe(original);
    yield* fs.writeFileString(path.join(home, "replacement"), script, {
      mode: 0o755,
    });
    yield* fs.writeFileString(
      npm,
      `${fixture}
root="$4/lib/node_modules"
mkdir -p "$(dirname "$root/${native}")" "$root/${dir}/bin"
cp "$base/replacement" "$root/${native}"
echo placeholder > "$root/${dir}/bin/doket"
`,
    );

    // Simulate losing the staged package after verification, during the swap.
    const swap = yield* Effect.flip(
      run(
        { request, npm },
        {
          ...fs,
          rename: (from, to) =>
            path.basename(from) === "doket" && path.basename(to) === "doket"
              ? fs.rename(`${from}.missing`, to)
              : fs.rename(from, to),
        },
      ),
    );

    expect(swap._tag).toBe("PlatformError");
    expect(yield* fs.readFileString(binary)).toBe(original);
    expect(yield* fs.readDirectory(path.join(root, "@lawsonoates"))).toEqual([
      "doket",
    ]);
    yield* run({ request, npm });
    expect(yield* fs.readFileString(binary)).toBe(script);

    // A second upgrade starts from the promoted executable, not the dependency.
    const entry = path.join(root, dir, "bin/doket");
    expect((yield* fs.stat(entry)).ino).toEqual((yield* fs.stat(binary)).ino);
    yield* run(
      { request, npm, binary: entry },
      { ...fs, link: (from, to) => fs.link(`${from}.missing`, to) },
    );
    expect(yield* fs.readFileString(entry)).toBe(script);
    expect((yield* fs.stat(entry)).ino).not.toEqual(
      (yield* fs.stat(binary)).ino,
    );
    expect(yield* fs.readDirectory(path.join(root, "@lawsonoates"))).toEqual([
      "doket",
    ]);
  },
);
