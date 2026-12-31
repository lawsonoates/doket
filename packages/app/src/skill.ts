import { Config, Effect, FileSystem, Path } from "effect";
import content from "../../../skills/doket/SKILL.md" with { type: "text" };

const hash = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex");

export const directories = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* Config.NonEmptyString("HOME");
  const shared = path.join(home, ".agents");

  const claude = yield* Config.String("CLAUDE_CONFIG_DIR").pipe(
    Config.withDefault(path.join(home, ".claude")),
  );

  // Only install for Claude Code when its config directory already exists.
  const info = yield* fs
    .stat(claude)
    .pipe(
      Effect.catchReasons("PlatformError", { NotFound: () => Effect.void }),
    );

  const roots =
    info?.type === "Directory" && claude !== shared
      ? [shared, claude]
      : [shared];

  return roots.map((root) => path.join(root, "skills", "doket"));
});

export const install = Effect.fn("Skill.install")(function* (force: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const type = (file: string) =>
    fs.lstat(file).pipe(
      Effect.map((info) => info.type),
      Effect.catchReasons("PlatformError", {
        NotFound: () => Effect.void,
      }),
    );

  return yield* Effect.forEach(yield* directories, (dir) =>
    Effect.gen(function* () {
      const file = path.join(dir, "SKILL.md");
      const marker = path.join(dir, ".doket");
      // Other skill managers often link to a checkout. Leave those links intact.
      const folder = yield* type(dir);

      if (folder && folder !== "Directory") {
        return { file: dir, status: "skipped" as const };
      }

      const skill = yield* type(file);
      const stamp = yield* type(marker);

      if ((skill && skill !== "File") || (stamp && stamp !== "File")) {
        return { file, status: "skipped" as const };
      }

      const current = skill ? yield* fs.readFileString(file) : undefined;

      if (current === content) {
        return { file, status: "current" as const };
      }

      // Only update a copy whose contents still match what doket wrote.
      if (
        !force &&
        current !== undefined &&
        (!stamp || (yield* fs.readFileString(marker)) !== hash(current))
      ) {
        return { file, status: "kept" as const };
      }

      yield* fs.makeDirectory(dir, { recursive: true });

      // Publish complete files without truncating existing links or partial writes.
      const stage = yield* fs.makeTempDirectoryScoped({
        directory: dir,
        prefix: ".doket-",
      });

      const copy = path.join(stage, "SKILL.md");
      const digest = path.join(stage, ".doket");
      yield* fs.writeFileString(copy, content);
      yield* fs.writeFileString(digest, hash(content));

      if (current === undefined) {
        yield* fs.link(copy, file);
      } else {
        yield* fs.rename(copy, file);
      }

      yield* fs.rename(digest, marker);

      return {
        file,
        status:
          current === undefined ? ("installed" as const) : ("updated" as const),
      };
    }).pipe(Effect.scoped),
  );
});
