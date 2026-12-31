import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import manifest from "../package.json";
import { check, fs, path, temporary } from "../test/fixtures.ts";

const { join } = path;
const main = join(import.meta.dir, "main.ts");

const binary =
  process.env.DOKET_BIN_PATH && path.resolve(process.env.DOKET_BIN_PATH);

const command = binary ? [binary] : [process.execPath, main];

let root: string;
let home: string;

const env = () => ({
  ...process.env,
  CLAUDE_CONFIG_DIR: undefined,
  HOME: root,
  DOKET_HOME: home,
  ISSUE_HOME: undefined,
});

const run = (
  args: string[],
  overrides: Record<string, string | undefined> = {},
) => {
  const result = Bun.spawnSync([...command, ...args], {
    env: { ...env(), ...overrides },
  });

  return {
    code: result.exitCode,
    err: result.stderr.toString().trim(),
    out: result.stdout.toString().trim(),
  };
};

const doket = (...args: string[]) => run(args);

const source = Effect.fnUntraced(function* (name: string, content: string) {
  const file = join(root, name);
  yield* fs.writeFileString(file, content);

  return file;
});

const add = Effect.fnUntraced(function* (
  project: string,
  name: string,
  content: string = "",
) {
  const result = doket("add", project, yield* source(name, content));
  expect(result.err).toBe("");

  return result.out;
});

const leftovers = Effect.gen(function* () {
  return (yield* fs.readDirectory(home)).filter((name) =>
    name.startsWith(".doket-"),
  );
});

beforeEach(async () => {
  root = await Effect.runPromise(temporary);
  home = join(root, "home");
});

afterEach(() =>
  Effect.runPromise(fs.remove(root, { force: true, recursive: true })),
);

describe("new", () => {
  check("creates an empty file and preserves project case", function* () {
    const { code, out } = doket("new", "eng-1", "notes.md");
    expect(code).toBe(0);
    expect(out).toBe(join(home, "eng-1", "notes.md"));
    expect(yield* fs.readFileString(out)).toBe("");
    expect(yield* leftovers).toEqual([]);
  });

  test("refuses a name that is taken", () => {
    doket("new", "ENG-1", "notes.md");
    const { code, err } = doket("new", "ENG-1", "notes.md");
    expect(code).toBe(1);
    expect(err).toContain("Already exists");
  });

  test.each(["", ".", "..", "../escape", "/absolute", "a/b", "a\\b", "a\nb"])(
    "rejects the project name %j before writing",
    async (project) => {
      expect(doket("new", project, "notes.md").code).toBe(1);
      expect(await Effect.runPromise(fs.exists(home))).toBe(false);
    },
  );

  test.each([["a/b.md"], ["../evil.md"], [".."]])(
    "rejects the name %s",
    async (name) => {
      expect(doket("new", "ENG-1", name).code).toBe(1);
      expect(await Effect.runPromise(fs.exists(join(home, "ENG-1")))).toBe(
        false,
      );
    },
  );

  check(
    "leaves no project behind when the file cannot be created",
    function* () {
      expect(doket("new", "ENG-1", "a".repeat(300)).code).toBe(1);
      expect(doket("ls").out).toBe("");
      expect(yield* leftovers).toEqual([]);
    },
  );

  check("rejects linked projects and skips them in listings", function* () {
    const outside = join(root, "outside");
    yield* fs.makeDirectory(outside);
    yield* fs.makeDirectory(home);
    yield* fs.symlink(outside, join(home, "linked"));
    yield* fs.symlink("loop", join(home, "loop"));
    yield* fs.symlink("missing", join(home, "dangling"));
    expect(doket("ls", "--json").out).toBe("[]");
    expect(doket("ls", "linked").code).toBe(1);
    expect(doket("path", "linked").code).toBe(1);
    expect(doket("new", "linked", "notes.md").code).toBe(1);
    expect(doket("add", "linked", yield* source("test.txt", "x")).code).toBe(1);
    expect(doket("new", "dangling", "notes.md").code).toBe(1);
    expect(yield* fs.exists(join(home, "missing"))).toBe(false);
    expect(yield* fs.readDirectory(outside)).toEqual([]);
    expect(yield* leftovers).toEqual([]);
  });
});

describe("add", () => {
  check("copies the file and leaves the source in place", function* () {
    const from = yield* source("repro.log", "line\n");
    const { code, out } = doket("add", "ENG-1", from);
    expect(code).toBe(0);
    expect(yield* fs.readFileString(out)).toBe("line\n");
    expect(yield* fs.exists(from)).toBe(true);
    expect((yield* fs.lstat(out)).nlink).toEqual(Option.some(1n));
    expect(yield* leftovers).toEqual([]);
  });

  check("refuses a name that is taken and keeps the original", function* () {
    yield* add("ENG-1", "repro.log", "first");

    const { code, err } = doket(
      "add",
      "ENG-1",
      yield* source("repro.log", "second"),
    );

    expect(code).toBe(1);
    expect(err).toContain("Already exists");
    expect(yield* fs.readFileString(join(home, "ENG-1", "repro.log"))).toBe(
      "first",
    );
  });

  test("leaves no project behind when the source is missing", () => {
    expect(doket("add", "ENG-1", join(root, "nope")).code).toBe(1);
    expect(doket("ls").out).toBe("");
  });

  check(
    "leaves no project behind when the source is a directory",
    function* () {
      const dir = join(root, "dir");
      yield* fs.makeDirectory(dir);
      expect(doket("add", "ENG-1", dir).code).toBe(1);
      expect(doket("ls").out).toBe("");
    },
  );

  // Root can read anything, so there is nothing to refuse.
  test.skipIf(process.getuid?.() === 0)(
    "leaves no project behind when the source is unreadable",
    async () => {
      const from = await Effect.runPromise(source("secret.txt", "x"));
      await Effect.runPromise(fs.chmod(from, 0o000));
      expect(doket("add", "ENG-1", from).code).toBe(1);
      expect(doket("ls").out).toBe("");
      expect(await Effect.runPromise(leftovers)).toEqual([]);
    },
  );

  test("exactly one of several parallel adds wins", async () => {
    const from = await Effect.runPromise(source("race.txt", "race"));

    const runs = Array.from({ length: 8 }, () =>
      Bun.spawn([...command, "add", "ENG-1", from], {
        env: env(),
        stderr: "ignore",
        stdout: "ignore",
      }),
    );

    const codes = await Promise.all(runs.map((run) => run.exited));
    expect(codes.filter((code) => code === 0)).toHaveLength(1);
    expect(await Effect.runPromise(leftovers)).toEqual([]);
  });
});

describe("ls and path", () => {
  check(
    "sorts numbered files numerically before ordinary filenames",
    function* () {
      const dir = join(home, "trip");

      const names = [
        "002.a.md",
        "002.b.csv",
        "999.end.md",
        "1000.more.md",
        ".env",
        "000.zero.md",
        "003.Not-normalized.md",
        "README",
      ];

      yield* fs.makeDirectory(dir, { recursive: true });
      yield* Effect.forEach(names, (name) =>
        fs.writeFileString(join(dir, name), ""),
      );
      expect(doket("ls", "trip").out.split("\n")).toEqual(
        names.map((name) => join(dir, name)),
      );
      expect(JSON.parse(doket("ls", "trip", "--json").out)).toEqual(
        names.map((name) => ({ project: "trip", name, path: join(dir, name) })),
      );
    },
  );

  check("excludes staging without reserving a project prefix", function* () {
    const stage = join(home, ".doket-\\abcdef");
    yield* fs.makeDirectory(stage, { recursive: true });
    yield* fs.makeDirectory(join(home, ".doket-abcdef"));
    expect(doket("ls").out).toBe(".doket-abcdef");
    expect(doket("new", path.basename(stage), "notes.md").code).toBe(1);
    expect(yield* fs.readDirectory(stage)).toEqual([]);
  });

  check("list projects and files, including dotfiles", function* () {
    yield* add("ENG-1", "repro.log");
    yield* add("ENG-1", ".env.sample");
    yield* add("japan-trip", "flow.png");
    const projects = ["ENG-1", "japan-trip"];
    expect(doket("ls").out.split("\n")).toEqual(projects);
    expect(doket("ls", "ENG-1").out.split("\n")).toEqual([
      join(home, "ENG-1", ".env.sample"),
      join(home, "ENG-1", "repro.log"),
    ]);
    expect(JSON.parse(doket("ls", "--json").out)).toEqual(
      projects.map((project) => ({ project, path: join(home, project) })),
    );
    expect(JSON.parse(doket("ls", "ENG-1", "--json").out)).toEqual(
      [".env.sample", "repro.log"].map((name) => ({
        project: "ENG-1",
        name,
        path: join(home, "ENG-1", name),
      })),
    );
  });

  check(
    "uses existing directories without changing their contents",
    function* () {
      const project = "Trip to 日本";
      const dir = join(home, project);
      const file = join(dir, "Travel plans.pdf");
      const code = join(dir, "src", "app.ts");
      yield* fs.makeDirectory(join(dir, "src"), { recursive: true });
      yield* fs.makeDirectory(join(home, ".archive"));
      yield* fs.writeFileString(join(home, "other"), "root file");
      yield* fs.writeFileString(file, "original");
      yield* fs.writeFileString(code, "source");

      expect(doket("ls").out.split("\n")).toEqual([".archive", project]);
      expect(doket("ls", ".archive", "--json").out).toBe("[]");
      expect(doket("ls", project).out).toBe(file);
      expect(doket("path", project).out).toBe(dir);
      expect(doket("path", project, "Travel plans.pdf").out).toBe(file);
      expect(doket("path", project, "src").code).toBe(1);
      expect(doket("new", "other", "notes.md").code).toBe(1);
      expect(doket("new", project, "Travel plans.pdf").code).toBe(1);
      expect(doket("new", project, "notes.md").out).toBe(join(dir, "notes.md"));
      expect(yield* add(project, "map.png")).toBe(join(dir, "map.png"));

      expect((yield* fs.readDirectory(dir)).sort()).toEqual([
        "Travel plans.pdf",
        "map.png",
        "notes.md",
        "src",
      ]);
      expect(yield* fs.readFileString(join(home, "other"))).toBe("root file");
      expect(yield* fs.readFileString(file)).toBe("original");
      expect(yield* fs.readFileString(code)).toBe("source");
    },
  );

  check("an empty store lists nothing and is not created", function* () {
    expect(doket("ls")).toEqual({ code: 0, err: "", out: "" });
    expect(doket("ls", "--json").out).toBe("[]");
    expect(yield* fs.exists(home)).toBe(false);
  });

  check("path finds what exists and fails for what does not", function* () {
    const file = yield* add("ENG-1", "repro.log");
    expect(doket("path", "ENG-1").out).toBe(join(home, "ENG-1"));
    expect(doket("path", "ENG-1", "repro.log").out).toBe(file);
    expect(doket("path", "ENG-1", "nope").code).toBe(1);
    expect(doket("path", "ENG-9").code).toBe(1);
  });

  check(
    "path with no arguments prints the store without creating it",
    function* () {
      expect(doket("path")).toEqual({ code: 0, err: "", out: home });
      expect(yield* fs.exists(home)).toBe(false);
    },
  );

  check(
    "resolves a linked root consistently for paths and listings",
    function* () {
      const real = join(root, "real");
      yield* fs.makeDirectory(real);
      yield* fs.symlink(real, home);
      yield* add("ENG-1", "repro.log");
      expect(doket("path").out).toBe(real);
      expect(doket("path", "ENG-1").out).toBe(join(real, "ENG-1"));
      expect(doket("ls", "ENG-1").out).toBe(join(real, "ENG-1", "repro.log"));
    },
  );

  check("defaults to ~/projects and leaves the old store alone", function* () {
    const defaults = { DOKET_HOME: undefined };
    const dir = join(root, "projects");
    const old = join(root, "Documents", "issue-files", "ENG-1");
    yield* fs.makeDirectory(old, { recursive: true });
    yield* fs.writeFileString(join(old, "notes.md"), "keep");

    expect(run(["path"], defaults).out).toBe(dir);
    expect(run(["ls", "--json"], defaults).out).toBe("[]");
    expect(run(["ls", "ENG-1"], defaults).code).toBe(1);
    expect(run(["path", "ENG-1"], defaults).code).toBe(1);
    expect(yield* fs.exists(dir)).toBe(false);
    expect(run(["new", "ENG-1", "notes.md"], defaults).out).toBe(
      join(dir, "ENG-1", "notes.md"),
    );
    expect(yield* fs.readFileString(join(old, "notes.md"))).toBe("keep");
  });

  check("uses ISSUE_HOME only when DOKET_HOME is unset", function* () {
    const legacy = join(root, "legacy");
    const fallback = { DOKET_HOME: undefined, ISSUE_HOME: legacy };
    expect(run(["path"], { ISSUE_HOME: legacy }).out).toBe(home);
    expect(run(["path"], fallback).out).toBe(legacy);
    expect(run(["new", "trip", "notes.md"], fallback).out).toBe(
      join(legacy, "trip", "notes.md"),
    );
    expect(yield* fs.exists(home)).toBe(false);
  });

  test("path rejects blank roots and treats empty variables as unset", () => {
    const blank = run(["path"], { DOKET_HOME: "   " });
    expect(blank.code).toBe(1);
    expect(blank.out).toBe("");
    expect(run(["path"], { DOKET_HOME: "", ISSUE_HOME: "" }).out).toBe(
      join(root, "projects"),
    );
  });

  check("symlinks are skipped by ls and refused by path", function* () {
    yield* add("ENG-1", "repro.log");
    yield* fs.symlink("loop", join(home, "ENG-1", "loop"));
    yield* fs.symlink(
      yield* source("outside.txt", ""),
      join(home, "ENG-1", "link.txt"),
    );
    expect(doket("ls", "ENG-1").out).toBe(join(home, "ENG-1", "repro.log"));
    expect(doket("path", "ENG-1", "link.txt").code).toBe(1);
  });
});

describe("the recipes in --help", () => {
  const recipes = () =>
    doket("--help")
      .out.split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(grep|rg|find) /u.test(line));

  const run = Effect.fnUntraced(function* (recipe: string | undefined) {
    const bin = join(root, "bin");
    yield* fs.makeDirectory(bin, { recursive: true });

    if (binary) {
      yield* fs.symlink(binary, join(bin, "doket"));
    } else {
      yield* fs.writeFileString(
        join(bin, "doket"),
        `#!/bin/sh\nexec "${process.execPath}" "${main}" "$@"\n`,
        { mode: 0o755 },
      );
    }

    const result = Bun.spawnSync(["sh", "-c", recipe ?? "false"], {
      env: {
        ...env(),
        PATH: `${bin}:${process.env.PATH}`,
      },
    });

    return result.stdout.toString();
  });

  beforeEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* add("japan-trip", "report.md", "text in a file\n");
        yield* add("japan-trip", ".env.sample", "text in a dotfile\n");
        yield* add("DES-2", "other.txt", "text elsewhere\n");
        yield* fs.writeFileString(join(home, ".gitignore"), "*\n");
        yield* fs.writeFileString(join(home, ".ignore"), "*\n");
      }),
    ),
  );

  check("grep searches every file, including dotfiles", function* () {
    const found = yield* run(recipes()[0]);
    expect(found).toContain(join(home, "japan-trip", "report.md"));
    expect(found).toContain(join(home, "japan-trip", ".env.sample"));
    expect(found).toContain(join(home, "DES-2", "other.txt"));
  });

  check("grep can be limited to one project", function* () {
    const found = yield* run(recipes()[1]);
    expect(found).toContain(join(home, "japan-trip", ".env.sample"));
    expect(found).not.toContain("DES-2");
  });

  test.skipIf(Bun.which("rg") === null)(
    "ripgrep finds hidden and ignored files",
    async () => {
      const found = await Effect.runPromise(run(recipes()[2]));
      expect(found).toContain(join(home, "japan-trip", ".env.sample"));
      expect(found).toContain(join(home, "DES-2", "other.txt"));
    },
  );

  check("find locates a file by name", function* () {
    expect((yield* run(recipes()[3])).trim()).toBe(
      join(home, "japan-trip", "report.md"),
    );
  });
});

const bundled = await Effect.runPromise(
  fs.readFileString(
    join(import.meta.dir, "..", "..", "..", "skills", "doket", "SKILL.md"),
  ),
);

describe("skill install", () => {
  const copy = (agent: string) =>
    join(root, agent, "skills", "doket", "SKILL.md");

  check(
    "installs the bundled skill without creating a Claude config or project root",
    function* () {
      const { code, err, out } = doket("skill", "install");
      expect(code).toBe(0);
      expect(err).toBe("");
      expect(out).toContain(copy(".agents"));
      expect(yield* fs.readFileString(copy(".agents"))).toBe(bundled);
      expect(yield* fs.exists(join(root, ".claude"))).toBe(false);
      expect(yield* fs.exists(home)).toBe(false);
    },
  );

  check("also writes for Claude Code when it is set up", function* () {
    yield* fs.makeDirectory(join(root, ".claude"));
    expect(doket("skill", "install").code).toBe(0);
    expect(yield* fs.readFileString(copy(".claude"))).toBe(bundled);
    expect(doket("skill", "install").out).toBe(
      [".agents", ".claude"]
        .map((agent) => `Agent skill is up to date: ${copy(agent)}`)
        .join("\n"),
    );
  });

  check(
    "honors CLAUDE_CONFIG_DIR instead of the default directory",
    function* () {
      yield* fs.makeDirectory(join(root, ".claude"));
      const dir = join(root, "custom config");
      yield* fs.makeDirectory(dir);
      expect(run(["skill", "install"], { CLAUDE_CONFIG_DIR: dir }).code).toBe(
        0,
      );
      expect(yield* fs.readFileString(copy("custom config"))).toBe(bundled);
      expect(yield* fs.exists(copy(".claude"))).toBe(false);
    },
  );

  check("updates a copy doket wrote", function* () {
    doket("skill", "install");
    const old = "an older release\n";
    yield* fs.writeFileString(copy(".agents"), old);
    yield* fs.writeFileString(
      join(copy(".agents"), "..", ".doket"),
      new Bun.CryptoHasher("sha256").update(old).digest("hex"),
    );
    expect(doket("skill", "install").out).toContain("Updated");
    expect(yield* fs.readFileString(copy(".agents"))).toBe(bundled);
  });

  check("keeps a changed copy unless forced", function* () {
    doket("skill", "install");
    yield* fs.writeFileString(copy(".agents"), "mine\n");
    expect(doket("skill", "install").out).toContain("Kept");
    expect(yield* fs.readFileString(copy(".agents"))).toBe("mine\n");
    expect(doket("skill", "install", "--force").code).toBe(0);
    expect(yield* fs.readFileString(copy(".agents"))).toBe(bundled);
  });

  check("keeps a skill installed by someone else", function* () {
    const file = copy(".agents");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "mine\n");
    expect(doket("skill", "install").out).toContain("Kept");
    expect(yield* fs.readFileString(file)).toBe("mine\n");
    expect(yield* fs.exists(join(file, "..", ".doket"))).toBe(false);
  });

  test.each(["SKILL.md", ".doket"])(
    "skips a dangling %s symlink",
    async (name) => {
      const dir = path.dirname(copy(".agents"));
      await Effect.runPromise(fs.makeDirectory(dir, { recursive: true }));
      const target = join(root, "outside");
      await Effect.runPromise(fs.symlink(target, join(dir, name)));
      expect(doket("skill", "install").out).toContain("Skipped");
      expect(await Effect.runPromise(fs.exists(target))).toBe(false);
      expect((await Effect.runPromise(fs.lstat(join(dir, name)))).type).toBe(
        "SymbolicLink",
      );
    },
  );

  check("leaves a linked skill directory alone even when forced", function* () {
    const dir = join(root, ".agents", "skills");
    yield* fs.makeDirectory(dir, { recursive: true });
    const target = join(root, "outside");
    yield* fs.makeDirectory(target);
    yield* fs.symlink(target, join(dir, "doket"));
    expect(doket("skill", "install", "--force").out).toContain("Skipped");
    expect(yield* fs.readDirectory(target)).toEqual([]);
  });
});

describe("the command", () => {
  test("documents read-only upgrade checks", () => {
    const result = doket("upgrade", "--help");
    expect(result.code).toBe(0);
    expect(result.out).toContain("--check");
    expect(result.err).toBe("");
  });

  test("generates shell completions", () => {
    const result = doket("--completions", "bash");
    expect(result.code).toBe(0);
    expect(result.out).toContain("doket");
    expect(result.err).toBe("");
  });

  test("reports its version", () => {
    expect(doket("--version").out).toBe(`doket v${manifest.version}`);
  });

  test("search is gone", () => {
    expect(doket("search", "anything").code).toBe(1);
  });

  test("usage errors exit 1 and write to stderr", () => {
    const { code, err, out } = doket("frobnicate");
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("frobnicate");
  });
});
