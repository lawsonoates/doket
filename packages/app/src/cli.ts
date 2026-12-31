import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { install } from "./skill.ts";
import { Issue, Name, Service as Store } from "./store.ts";
import { upgrade } from "./upgrade.ts";

const issue = Argument.String("issue").pipe(
  Argument.map((value) => value.toUpperCase()),
  Argument.withSchema(Issue),
);

const name = Argument.String("name").pipe(Argument.withSchema(Name));

const json = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print a JSON array"),
);

const print = <A>(
  items: readonly A[],
  structured: boolean,
  line: (item: A) => string,
) =>
  items.length === 0 && !structured
    ? Effect.void
    : Console.log(
        structured ? JSON.stringify(items) : items.map(line).join("\n"),
      );

const create = Command.make("new", { issue, name }, (input) =>
  Effect.gen(function* () {
    const store = yield* Store;
    yield* Console.log(yield* store.create(input));
  }),
).pipe(
  Command.withDescription("Create an empty file and print its absolute path"),
);

const add = Command.make(
  "add",
  { issue, source: Argument.String("source") },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store;
      yield* Console.log(yield* store.add(input));
    }),
).pipe(
  Command.withDescription(
    "Copy a file into an issue and print its absolute path",
  ),
);

const list = Command.make(
  "ls",
  { issue: issue.pipe(Argument.optional), json },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store;

      if (Option.isSome(input.issue)) {
        yield* print(
          yield* store.list(input.issue.value),
          input.json,
          (file) => file.path,
        );

        return;
      }

      yield* print(yield* store.issues, input.json, (dir) => dir.issue);
    }),
).pipe(
  Command.withDescription("List an issue's files, or list all stored issues"),
);

const path = Command.make(
  "path",
  {
    issue: issue.pipe(Argument.optional),
    name: name.pipe(Argument.optional),
  },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store;
      yield* Console.log(
        Option.isSome(input.issue)
          ? yield* store.path({
              issue: input.issue.value,
              name: Option.getOrUndefined(input.name),
            })
          : yield* store.home,
      );
    }),
).pipe(
  Command.withDescription(
    "Print the absolute path of the store, or of an existing issue or file",
  ),
);

const messages = {
  current: "Agent skill is up to date",
  installed: "Installed the agent skill",
  kept: "Kept your changed agent skill (--force replaces it)",
  skipped: "Skipped a linked or nonstandard skill path",
  updated: "Updated the agent skill",
};

const setup = Command.make(
  "install",
  {
    force: Flag.Boolean("force").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Replace a skill that has been changed"),
    ),
  },
  (input) =>
    Effect.gen(function* () {
      yield* print(
        yield* install(input.force),
        false,
        (result) => `${messages[result.status]}: ${result.file}`,
      );
    }),
).pipe(Command.withDescription("Install or update the agent skill"));

const skill = Command.make("skill").pipe(
  Command.withDescription("Manage the Doket skill for coding agents"),
  Command.withSubcommands([setup]),
);

const update = Command.make(
  "upgrade",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Show the latest version without installing it"),
    ),
  },
  ({ check }) => upgrade({ check }),
).pipe(Command.withDescription("Upgrade Doket to the latest stable release"));

export const command = Command.make("doket").pipe(
  Command.withDescription("Keep the files for each Linear issue together"),
  Command.withSubcommands([create, add, list, path, skill, update]),
  Command.withExamples([
    {
      command: 'grep -rn "text" "$(doket path)"',
      description: "Search the text of every file",
    },
    {
      command: 'grep -rn "text" "$(doket path ENG-123)"',
      description: "Search the text of one issue's files",
    },
    {
      command: 'rg --hidden --no-ignore "text" "$(doket path)"',
      description:
        "Use ripgrep, which otherwise skips hidden and ignored files",
    },
    {
      command: 'find "$(doket path)" -type f -iname "*report*"',
      description: "Find files by name",
    },
  ]),
);
