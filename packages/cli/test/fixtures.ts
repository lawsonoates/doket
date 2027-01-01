import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Path } from "effect";
import { test } from "bun:test";

export const check = (
  name: string,
  body: () => Effect.fn.Return<void, unknown>,
) => test(name, () => Effect.runPromise(Effect.gen(body)));

export const fs = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(BunFileSystem.layer)),
);

export const path = Effect.runSync(
  Path.Path.pipe(Effect.provide(BunPath.layer)),
);

// Canonicalize the temporary directory so paths match Doket on macOS too.
export const temporary = fs
  .makeTempDirectory({ prefix: "doket test-" })
  .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
