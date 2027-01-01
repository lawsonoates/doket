import { Name, Project } from "@doket/core/project";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { install } from "./skill.ts";
import { Store } from "./store.ts";
import { upgrade } from "./upgrade.ts";

const project = Argument.String("project").pipe(Argument.withSchema(Project));

const name = Argument.String("name").pipe(Argument.withSchema(Name));

const description = Argument.String("description").pipe(
  Argument.withDescription(
    "Describe the file in one quoted phrase. Aim for 6–16 words; Doket adds the number and extension.",
  ),
);

const extension = Flag.String("ext").pipe(
  Flag.optional,
  Flag.map(Option.getOrUndefined),
);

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

const create = Command.make(
  "new",
  {
    project,
    description,
    extension: extension.pipe(
      Flag.withDescription("File extension (default: md)"),
    ),
  },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store.Service;
      yield* Console.log(yield* store.create(input));
    }),
).pipe(
  Command.withDescription(
    "Create an empty numbered file and print its absolute path",
  ),
  Command.withExamples([
    {
      command: 'doket new japan-trip "Why we chose Kyoto over Osaka"',
      description: "Start a Markdown note",
    },
    {
      command:
        'doket new japan-trip "Flight prices for the first week of April" --ext csv',
      description: "Create an empty CSV file",
    },
  ]),
);

const add = Command.make(
  "add",
  {
    project,
    source: Argument.String("source").pipe(
      Argument.withDescription("File to copy, keeping its extension"),
    ),
    description,
    extension: extension.pipe(
      Flag.withDescription("Supply an extension only when the source has none"),
    ),
  },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store.Service;
      yield* Console.log(yield* store.add(input));
    }),
).pipe(
  Command.withDescription("Create a numbered copy and print its absolute path"),
  Command.withExamples([
    {
      command:
        'doket add japan-trip itinerary.pdf "Train connections from Tokyo to Kyoto in April"',
      description: "Copy the PDF and leave the original in place",
    },
  ]),
);

const list = Command.make(
  "ls",
  { project: project.pipe(Argument.optional), json },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store.Service;

      if (Option.isSome(input.project)) {
        yield* print(
          yield* store.list(input.project.value),
          input.json,
          (file) => file.path,
        );

        return;
      }

      yield* print(yield* store.projects, input.json, (dir) => dir.project);
    }),
).pipe(
  Command.withDescription("List projects or the top-level files in a project"),
);

const path = Command.make(
  "path",
  {
    project: project.pipe(Argument.optional),
    name: name.pipe(Argument.optional),
  },
  (input) =>
    Effect.gen(function* () {
      const store = yield* Store.Service;
      yield* Console.log(
        Option.isSome(input.project)
          ? yield* store.path({
              project: input.project.value,
              name: Option.getOrUndefined(input.name),
            })
          : yield* store.home,
      );
    }),
).pipe(
  Command.withDescription(
    "Print the absolute path of the project root, an existing project or a file",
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
  Command.withDescription("Organize files in project directories"),
  Command.withSubcommands([create, add, list, path, skill, update]),
  Command.withExamples([
    {
      command: 'grep -rn "text" "$(doket path)"',
      description: "Search the text of every file",
    },
    {
      command: 'grep -rn "text" "$(doket path japan-trip)"',
      description: "Search the text of one project's files",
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
