#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Cause, Console, Effect, Exit, Option, Predicate } from "effect";
import { CliError, Command } from "effect/cli";
import manifest from "../package.json";
import { command } from "./cli.ts";
import { Store } from "./store.ts";

Effect.gen(function* () {
  const terminal = yield* Console.Console;
  const output: (readonly unknown[])[] = [];
  // Effect renders usage before a parse failure. Commit output to the right stream on exit.
  yield* Command.run(command, {
    version: manifest.version,
  }).pipe(
    Effect.catchTag("ShowHelp", (err) =>
      err.errors.length === 0 ? Effect.void : Effect.fail(err),
    ),
    Effect.provideService(Console.Console, {
      ...terminal,
      log: (...args) => output.push(args),
    }),
    Effect.onExit((exit) =>
      Effect.forEach(
        output,
        (args) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              terminal.log(...args);
            } else {
              terminal.error(...args);
            }
          }),
        { discard: true },
      ),
    ),
  );
}).pipe(
  Effect.provide([BunServices.layer, Store.defaultLayer]),
  Effect.catchCause((cause) => {
    process.exitCode = Cause.hasInterruptsOnly(cause) ? 130 : 1;
    const err = Cause.findErrorOption(cause);

    if (
      Option.isSome(err) &&
      CliError.isCliError(err.value) &&
      (Predicate.isTagged(err.value, "ShowHelp") ||
        Predicate.isTagged(err.value, "UserError"))
    ) {
      return Effect.void;
    }

    return Console.error(
      Option.isSome(err) ? `doket: ${err.value.message}` : Cause.pretty(cause),
    );
  }),
  BunRuntime.runMain,
);
