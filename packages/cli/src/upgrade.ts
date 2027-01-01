import { Config, Console, Effect, FileSystem, Path, Schema } from "effect";
import manifest from "../package.json";
import { directories } from "./skill.ts";

const repo = "lawsonoates/doket";
const pkg = "@lawsonoates/doket";
const platform = `doket-${process.platform}-${process.arch}`;
const asset = `${platform}.tar.gz`;

type Request = (url: string, options: RequestInit) => Promise<Response>;

const version = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
);

const registry = Schema.Struct({ version });

const release = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      digest: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

class Failure extends Schema.TaggedError<
  Failure,
  { readonly brand: unique symbol }
>()("UpgradeFailed", {
  message: Schema.String,
}) {}

const fail = (message: string) => new Failure({ message });

const get = Effect.fnUntraced(function* (
  request: Request,
  url: string,
  timeout: number,
) {
  const response = yield* Effect.tryPromise({
    try: () => request(url, { signal: AbortSignal.timeout(timeout) }),
    catch: (err) => fail(`Could not fetch ${url}: ${String(err)}`),
  });

  if (!response.ok)
    return yield* fail(`Could not fetch ${url} (HTTP ${response.status})`);

  return response;
});

const run = (cmd: string[]) =>
  Effect.tryPromise({
    try: async () => {
      const child = Bun.spawn(cmd, {
        stdout: "pipe",
        stderr: "inherit",
        timeout: 120_000,
      });

      const [code, out] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
      ]);

      return { code, out: out.trim() };
    },
    catch: (err) => fail(`Could not run ${cmd[0]}: ${String(err)}`),
  }).pipe(
    Effect.flatMap(({ code, out }) =>
      code === 0
        ? Effect.succeed(out)
        : Effect.fail(fail(`${cmd[0]} ${cmd[1]} failed (exit ${code})`)),
    ),
  );

const verify = Effect.fnUntraced(function* (file: string, next: string) {
  if ((yield* run([file, "--version"])) !== `doket v${next}`) {
    return yield* fail(`Downloaded executable did not report doket v${next}`);
  }
});

// Stage npm's complete global package, including its optional native dependency.
// npm can report a successful install even if that dependency failed to install.
const upgradeNpm = Effect.fnUntraced(function* (
  binary: string,
  next: string,
  npm: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* run([npm, "root", "--global"]));
  const dir = path.join(root, pkg);
  const entry = path.join("bin", "doket");
  const native = path.join("node_modules", platform, entry);

  if (
    (binary !== path.join(dir, entry) && binary !== path.join(dir, native)) ||
    (yield* fs.lstat(dir)).type !== "Directory"
  ) {
    return yield* fail(
      `This is not a global npm install. Update ${pkg} with the package manager that installed it.`,
    );
  }

  const stage = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(dir),
    prefix: ".doket-",
  });

  yield* run([
    npm,
    "install",
    "--global",
    "--prefix",
    stage,
    "--ignore-scripts",
    "--include=optional",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org",
    `${pkg}@${next}`,
  ]);

  // npm skipped lifecycle scripts. Promote the verified binary ourselves.
  const copy = path.join(stage, "lib", "node_modules", pkg);
  const source = path.join(copy, native);
  const target = path.join(copy, entry);
  yield* verify(source, next);
  yield* fs.remove(target);
  yield* fs
    .link(source, target)
    .pipe(Effect.catch(() => fs.copyFile(source, target)));
  yield* verify(target, next);

  // Keep the previous package outside automatic cleanup until the swap succeeds.
  const backup = `${stage}.previous`;

  const restore = fs
    .rename(backup, dir)
    .pipe(
      Effect.mapError(() =>
        fail(`Could not restore ${dir}. Previous package saved at ${backup}`),
      ),
    );

  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      yield* fs.rename(dir, backup);
      yield* fs.rename(copy, dir).pipe(Effect.tapError(() => restore));
      yield* fs
        .remove(backup, { recursive: true })
        .pipe(
          Effect.catch(() =>
            Console.error(`Could not remove previous package at ${backup}`),
          ),
        );
    }),
  );
});

const standalone = Effect.fnUntraced(function* (
  binary: string,
  next: string,
  digest: string | null | undefined,
  request: Request,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  if (!digest || !/^sha256:[a-f0-9]{64}$/u.test(digest)) {
    return yield* fail(`Missing release asset or checksum for ${asset}`);
  }

  const stage = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(binary),
    prefix: ".doket-",
  });

  const response = yield* get(
    request,
    `https://github.com/${repo}/releases/download/v${next}/${asset}`,
    120_000,
  );

  const bytes = yield* Effect.tryPromise({
    try: () => response.bytes(),
    catch: (err) => fail(`Could not download ${asset}: ${String(err)}`),
  });

  if (`sha256:${Bun.SHA256.hash(bytes, "hex")}` !== digest) {
    return yield* fail(`Checksum mismatch for ${asset}`);
  }

  // Read only the expected entry. Never extract arbitrary archive paths.
  const data = yield* Effect.tryPromise({
    try: async () =>
      (await new Bun.Archive(bytes).files()).get("doket")?.bytes(),
    catch: () => fail(`Invalid archive: ${asset}`),
  });

  if (!data?.length) return yield* fail(`Missing doket executable in ${asset}`);
  const file = path.join(stage, "doket");
  yield* fs.writeFile(file, data);
  yield* fs.chmod(file, 0o755);
  yield* verify(file, next);
  yield* fs.rename(file, binary);
});

export const upgrade = Effect.fn("Upgrade.run")(function* ({
  check,
  binary = process.execPath,
  request = fetch,
  npm = "npm",
}: {
  check: boolean;
  binary?: string;
  request?: Request;
  npm?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const managed = binary.includes("/node_modules/");
  const source = managed ? "npm" : "GitHub";

  const url = managed
    ? "https://registry.npmjs.org/@lawsonoates%2Fdoket/latest"
    : `https://api.github.com/repos/${repo}/releases/latest`;

  const response = yield* get(request, url, 15_000);

  const info = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => fail(`Invalid release metadata from ${source}`),
  });

  const github = !managed && Schema.is(release)(info) ? info : undefined;

  const next =
    managed && Schema.is(registry)(info)
      ? info.version
      : github?.tag_name.replace(/^v/u, "");

  if (!Schema.is(version)(next))
    return yield* fail(`Invalid release metadata from ${source}`);
  const current = manifest.version;

  if (Bun.semver.order(next, current) <= 0) {
    return yield* Console.log(
      `doket v${current} is up to date (latest on ${source}: v${next}).`,
    );
  }

  if (check) {
    return yield* Console.log(
      `Update available on ${source}: doket v${current} → v${next}. Run doket upgrade to install.`,
    );
  }

  if (managed) {
    yield* upgradeNpm(binary, next, npm);
  } else {
    const dir = yield* Config.String("DOKET_INSTALL").pipe(
      Config.withDefault(
        path.join(yield* Config.NonEmptyString("HOME"), ".local", "bin"),
      ),
    );

    if (
      !(yield* fs.exists(dir)) ||
      binary !== path.join(yield* fs.realPath(dir), "doket")
    ) {
      return yield* fail(
        "Refusing to replace a development or unknown executable. For a custom standalone install, set DOKET_INSTALL to its directory.",
      );
    }

    yield* standalone(
      binary,
      next,
      github?.assets.find((item) => item.name === asset)?.digest,
      request,
    );
  }

  yield* Console.log(`Upgraded doket v${current} → v${next}.`);
  yield* Effect.gen(function* () {
    const skip = yield* Config.String("DOKET_NO_SKILL").pipe(
      Config.withDefault(""),
    );

    if (skip === "1") return;

    const installed = yield* Effect.forEach(yield* directories, (dir) =>
      fs.exists(path.join(dir, ".doket")),
    );

    if (installed.some(Boolean))
      yield* Console.log(yield* run([binary, "skill", "install"]));
  }).pipe(
    Effect.catch(() =>
      Console.error(
        "Could not refresh the agent skill. Retry with: doket skill install",
      ),
    ),
  );
}, Effect.scoped);
