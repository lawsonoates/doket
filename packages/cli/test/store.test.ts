import { Project } from "@doket/core/project";
import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Effect, Fiber, FileSystem, Layer, Option } from "effect";
import { badArgument } from "effect/PlatformError";
import { Store } from "../src/store.ts";
import { check, fs, path, temporary } from "./fixtures.ts";

const project = Project.make("Japan trip");
let root: string;
let home: string;
let dir: string;

const open = (home: string, filesystem = BunFileSystem.layer) =>
  Store.Service.pipe(
    Effect.provide(
      Store.layer(home).pipe(Layer.provide([filesystem, BunPath.layer])),
    ),
  );

beforeEach(async () => {
  root = await Effect.runPromise(temporary);
  home = path.join(root, "projects");
  dir = path.join(home, project);
});

afterEach(() => Effect.runPromise(fs.remove(root, { recursive: true })));

check("an invalid root fails instead of listing an empty store", function* () {
  const invalid = badArgument({
    module: "FileSystem",
    method: "realPath",
    description: "Invalid path",
  });

  const store = yield* open(
    home,
    FileSystem.layerNoop({ realPath: () => Effect.fail(invalid) }),
  );

  expect(yield* Effect.flip(store.projects)).toBe(invalid);
});

check(
  "normalizes descriptions and preserves the source and its extension",
  function* () {
    const store = yield* open(home);
    const source = path.join(root, "report.v2.PDF");
    yield* fs.writeFileString(source, "original");

    const note = yield* store.create({
      project,
      description: "  WHY---we chose Kyoto, over Osaka!  ",
    });

    expect(note).toBe(path.join(dir, "001.why-we-chose-kyoto-over-osaka.md"));
    expect(yield* fs.readFileString(note)).toBe("");

    const copy = yield* store.add({
      project,
      source,
      description: "Cafe\u0301 prices in 東京 — 2027",
    });

    expect(copy).toBe(path.join(dir, "002.café-prices-in-東京-2027.PDF"));
    expect(yield* fs.readFileString(copy)).toBe("original");
    yield* fs.writeFileString(copy, "edited");
    expect(yield* fs.readFileString(source)).toBe("original");

    const csv = yield* store.create({
      project,
      description: "fares",
      extension: "csv",
    });

    expect(csv).toBe(path.join(dir, "003.fares.csv"));
    expect(yield* fs.readDirectory(home)).toEqual([project]);
  },
);

check(
  "normalizes Unicode words and reads back the generated filename",
  function* () {
    const store = yield* open(home);

    const note = yield* store.create({
      project,
      description: "APIKey 🗺️ 10MB — हिन्दी",
      extension: ".MD",
    });

    expect(note).toBe(path.join(dir, "001.apikey-10mb-हिन्दी.MD"));
    expect(yield* store.create({ project, description: "next" })).toBe(
      path.join(dir, "002.next.md"),
    );
  },
);

check(
  "counts matching top-level files only and reuses a deleted maximum",
  function* () {
    const store = yield* open(home);
    const sub = path.join(dir, "850.folder.md");
    yield* fs.makeDirectory(sub, { recursive: true });
    yield* fs.writeFileString(path.join(sub, "990.nested.md"), "");
    yield* fs.symlink(sub, path.join(dir, "980.link.md"));

    const names = [
      "001.first.md",
      "007.later.csv",
      "99.short.md",
      "910.Uppercase.md",
      "920.bad--slug.md",
      "930.extra.part.md",
      "940.missing",
      "950.invalid.-ext",
      "960.🗺️.md",
      `970.${"a".repeat(121)}.md`,
      "README.md",
    ];

    yield* Effect.forEach(names, (name) =>
      fs.writeFileString(path.join(dir, name), "keep"),
    );
    const file = yield* store.create({ project, description: "Next" });
    expect(file).toBe(path.join(dir, "008.next.md"));
    yield* fs.remove(file);
    expect(yield* store.create({ project, description: "Replacement" })).toBe(
      path.join(dir, "008.replacement.md"),
    );
    expect(yield* fs.readFileString(path.join(dir, "007.later.csv"))).toBe(
      "keep",
    );
  },
);

check(
  "expands past 999 and retains precision above safe integers",
  function* () {
    const store = yield* open(home);
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "999.existing.md"), "");
    expect(yield* store.create({ project, description: "next" })).toBe(
      path.join(dir, "1000.next.md"),
    );
    yield* fs.writeFileString(path.join(dir, "9007199254740993.large.md"), "");
    expect(yield* store.create({ project, description: "more" })).toBe(
      path.join(dir, "9007199254740994.more.md"),
    );
  },
);

check(
  "measures normalized descriptions in UTF-8 bytes before writing",
  function* () {
    const store = yield* open(home);
    const description = "界".repeat(40);

    const long = yield* Effect.flip(
      store.create({ project, description: `${description}a` }),
    );

    expect(long.message).toContain("121 UTF-8 bytes");
    expect(long.message).toContain("120");

    const empty = yield* Effect.flip(
      store.create({ project, description: " --?! 🗺️ " }),
    );

    expect(empty.message).toContain("0 UTF-8 bytes");
    expect(yield* fs.exists(home)).toBe(false);
    expect(
      yield* store.create({ project, description: `!! ${description} ..` }),
    ).toBe(path.join(dir, `001.${description}.md`));
  },
);

test.each(["", ".", "../md", "a/b", "a\\b", "bad\next", "md.txt"])(
  "rejects extension %j before creating the root",
  async (extension) => {
    const store = await Effect.runPromise(open(home));

    const error = await Effect.runPromise(
      Effect.flip(store.create({ project, description: "safe", extension })),
    );

    expect(error.message).toContain("extension");
    expect(await Effect.runPromise(fs.exists(home))).toBe(false);
  },
);

check(
  "checks the complete filename again at a digit boundary and releases the lock",
  function* () {
    const store = yield* open(home);
    const extension = "a".repeat(249);
    const description = "x";

    const large = yield* Effect.flip(
      store.create({ project, description, extension: `${extension}a` }),
    );

    expect(large.message).toContain("256 UTF-8 bytes");
    expect(large.message).toContain("255");
    expect(yield* fs.exists(home)).toBe(false);
    expect(yield* store.create({ project, description, extension })).toBe(
      path.join(dir, `001.x.${extension}`),
    );
    yield* fs.writeFileString(path.join(dir, "999.previous.md"), "");

    const err = yield* Effect.flip(
      store.create({ project, description, extension }),
    );

    expect(err.message).toContain("256 UTF-8 bytes");
    expect(yield* fs.readDirectory(home)).toEqual([project]);
    expect(yield* store.create({ project, description })).toBe(
      path.join(dir, "1000.x.md"),
    );
  },
);

check(
  "refuses a taken destination without replacing the link or its target",
  function* () {
    const store = yield* open(home);
    const target = path.join(root, "outside");
    const link = path.join(dir, "001.notes.md");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(target, "keep");
    yield* fs.symlink(target, link);

    const error = yield* Effect.flip(
      store.create({ project, description: "notes" }),
    );

    expect(error.message).toContain("Already exists");
    expect(yield* fs.readLink(link)).toBe(target);
    expect(yield* fs.readFileString(target)).toBe("keep");
    expect(yield* fs.readDirectory(home)).toEqual([project]);
  },
);

check("a waiting writer resumes when the lock holder is killed", function* () {
  const store = yield* open(home);
  yield* fs.makeDirectory(dir, { recursive: true });
  const holder = path.join(import.meta.dir, "hold.ts");

  const writer = yield* Effect.acquireUseRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, holder], {
        cwd: dir,
        stdout: "pipe",
        stderr: "inherit",
      }),
    ),
    (child) =>
      Effect.gen(function* () {
        const signal = yield* Effect.promise(() =>
          child.stdout.getReader().read(),
        );

        expect(new TextDecoder().decode(signal.value).trim()).toBe("locked");

        const fiber = yield* Effect.forkChild(
          store.create({ project, description: "waiting" }),
        );

        const result = yield* Fiber.join(fiber).pipe(
          Effect.timeoutOption("100 millis"),
        );

        expect(Option.isNone(result)).toBe(true);

        return fiber;
      }),
    (child) =>
      Effect.promise(async () => {
        child.kill("SIGKILL");
        await child.exited;
        expect(child.signalCode).toBe("SIGKILL");
      }),
  );

  expect(yield* Fiber.join(writer)).toBe(path.join(dir, "001.waiting.md"));
  expect(yield* fs.readDirectory(home)).toEqual([project]);
});

check(
  "independent stores assign distinct numbers to concurrent creates and imports",
  function* () {
    const source = path.join(root, "price.csv");
    yield* fs.writeFileString(source, "price");

    const numbers = Array.from({ length: 12 }, (_, i) =>
      String(i + 1).padStart(3, "0"),
    );

    const files = yield* Effect.forEach(
      numbers,
      (id, i) =>
        Effect.gen(function* () {
          const store = yield* open(home);
          const description = `quote ${id}`;

          return i % 2 === 0
            ? yield* store.create({ project, description })
            : yield* store.add({ project, source, description });
        }),
      { concurrency: "unbounded" },
    );

    expect(files.map((file) => path.basename(file).slice(0, 3)).sort()).toEqual(
      numbers,
    );
    expect(yield* fs.readDirectory(home)).toEqual([project]);
    expect(yield* fs.readDirectory(dir)).toHaveLength(numbers.length);
  },
);
