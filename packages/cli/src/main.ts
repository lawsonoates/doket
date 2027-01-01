#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Cause,
  Config,
  Console,
  Effect,
  Exit,
  Layer,
  Option,
  Path,
  Predicate,
} from "effect";
import { CliError, Command } from "effect/cli";
import manifest from "../package.json";
import { command } from "./cli.ts";
import { layer } from "./store.ts";

const storage = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* Config.option(Config.String("DOKET_HOME"));

    if (Option.isSome(root)) return layer(root.value);

    const legacy = yield* Config.option(Config.String("ISSUE_HOME"));

    if (Option.isSome(legacy)) return layer(legacy.value);

    const home = yield* Config.NonEmptyString("HOME");

    return layer(path.join(home, "projects"));
  }),
);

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
  Effect.provide(storage.pipe(Layer.provideMerge(BunServices.layer))),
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
