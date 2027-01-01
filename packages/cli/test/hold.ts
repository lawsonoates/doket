import { Console, Effect } from "effect";
import { lock } from "../src/lock.ts";
import { fs } from "./fixtures.ts";

// Signal readiness only after acquiring the same lock as a writer.
await Effect.runPromise(
  Effect.gen(function* () {
    yield* lock(fs, ".");
    yield* Console.log("locked");
    yield* Effect.sleep("10 seconds");
  }).pipe(Effect.scoped),
);
