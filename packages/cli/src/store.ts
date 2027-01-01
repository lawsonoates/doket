import * as Filename from "@doket/core/filename";
import { type Name, Project } from "@doket/core/project";
import { BunFileSystem, BunPath } from "@effect/platform-bun";
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import type { PlatformError } from "effect/PlatformError";
import { lock } from "./lock.ts";

export class Missing extends Schema.TaggedError<
  Missing,
  { readonly brand: unique symbol }
>()("Missing", {
  path: Schema.String,
}) {
  override get message() {
    return `Not found: ${this.path}`;
  }
}

export class Exists extends Schema.TaggedError<
  Exists,
  { readonly brand: unique symbol }
>()("Exists", {
  path: Schema.String,
}) {
  override get message() {
    return `Already exists: ${this.path}. Choose another description.`;
  }
}

export class Invalid extends Schema.TaggedError<
  Invalid,
  { readonly brand: unique symbol }
>()("Invalid", {
  message: Schema.String,
}) {}

export type Error =
  Missing | Exists | Invalid | Filename.InvalidFilename | PlatformError;

export interface Directory {
  readonly project: Project;
  readonly path: string;
}

export interface Artifact extends Directory {
  readonly name: string;
}

interface Write extends Filename.Input {
  readonly project: Project;
}

export interface Interface {
  readonly add: (
    input: Write & { readonly source: string },
  ) => Effect.Effect<string, Error>;
  readonly create: (input: Write) => Effect.Effect<string, Error>;
  readonly home: Effect.Effect<string, Error>;
  readonly projects: Effect.Effect<readonly Directory[], Error>;
  readonly list: (
    project: Project,
  ) => Effect.Effect<readonly Artifact[], Error>;
  readonly path: (input: {
    project: Project;
    name?: Name;
  }) => Effect.Effect<string, Error>;
}

export class Service extends Context.Service<Service, Interface>()(
  "doket/Store",
) {}

const failure =
  (path: string) =>
  <A, R>(op: Effect.Effect<A, PlatformError, R>) =>
    op.pipe(
      Effect.catchReasons("PlatformError", {
        AlreadyExists: () => Effect.fail(new Exists({ path })),
        NotFound: () => Effect.fail(new Missing({ path })),
      }),
    );

export const layer = (root: string) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      if (root.trim().length === 0) {
        return yield* new Invalid({
          message: "Project root must not be empty",
        });
      }

      const home = path.resolve(root);
      const base = fs.realPath(home).pipe(failure(home));

      const directory = Effect.fnUntraced(function* (
        project: Project,
        create = false,
      ) {
        const dir = path.join(yield* base, project);

        if (create) {
          // Another writer may have created the project. Check the entry either way.
          yield* fs.makeDirectory(dir).pipe(
            Effect.catchReasons("PlatformError", {
              AlreadyExists: () => Effect.void,
            }),
          );
        }

        const info = yield* fs.lstat(dir).pipe(failure(dir));

        if (info.type !== "Directory") {
          return yield* new Invalid({
            message: `Expected an ordinary project directory: ${dir}`,
          });
        }

        return dir;
      });

      const entries = Effect.fnUntraced(function* (
        dir: string,
        type: "Directory" | "File",
        filter?: (name: string) => boolean,
      ) {
        const names = yield* fs.readDirectory(dir).pipe(failure(dir));

        return yield* Effect.filter(
          filter ? names.filter(filter) : names,
          (name) =>
            fs.lstat(path.join(dir, name)).pipe(
              Effect.map((info) => info.type === type),
              // Entries can disappear between reading the directory and checking their type.
              Effect.catchReasons("PlatformError", {
                NotFound: () => Effect.succeed(false),
              }),
            ),
        );
      });

      // Finish staging before creating a project so a failed copy leaves no empty directory.
      const publish = Effect.fnUntraced(function* (
        input: Write,
        write: (file: string) => Effect.Effect<void, PlatformError>,
      ) {
        const suffix = yield* Filename.prepare(input);
        yield* fs.makeDirectory(home, { recursive: true });

        const stage = yield* fs.makeTempDirectoryScoped({
          directory: yield* base,
          // A literal backslash is legal on Linux and macOS but cannot be
          // a Project. Concurrent commands cannot list or write into staging.
          prefix: ".doket-\\",
        });

        const copy = path.join(stage, "file");
        yield* write(copy);

        // Keep the scan and link under one lock even for different descriptions.
        const dir = yield* directory(input.project, true);
        yield* lock(fs, dir);
        const names = yield* entries(dir, "File", Filename.candidate);
        const name = yield* Filename.next(names, suffix);
        const file = path.join(dir, name);

        // Publish the complete copy atomically, refusing any existing entry.
        yield* fs.link(copy, file).pipe(failure(file));

        return file;
      }, Effect.scoped);

      const projects = Effect.gen(function* () {
        const dir = yield* base;
        const names = yield* entries(dir, "Directory");

        return names
          .filter(Schema.is(Project))
          .sort()
          .map((project) => ({
            project,
            path: path.join(dir, project),
          }));
      }).pipe(
        Effect.catchTag("Missing", () => Effect.succeed([])),
        Effect.withSpan("Store.projects"),
      );

      const list = Effect.fn("Store.list")(function* (project: Project) {
        const dir = yield* directory(project);
        const names = yield* entries(dir, "File");

        return Filename.sort(names).map((name) => ({
          project,
          name,
          path: path.join(dir, name),
        }));
      });

      return Service.of({
        add: Effect.fn("Store.add")(function* (input) {
          const source = path.resolve(input.source);

          const info = yield* fs.stat(source).pipe(failure(source));

          if (info.type !== "File") {
            return yield* new Invalid({
              message: `Expected a file: ${source}`,
            });
          }

          const ext = path.extname(source);

          if (ext.length > 1 && input.extension !== undefined) {
            return yield* new Invalid({
              message: `The source already has the extension ${ext}. Omit --ext.`,
            });
          }

          if (ext.length <= 1 && input.extension === undefined) {
            return yield* new Invalid({
              message:
                "The source has no extension. Specify its format with --ext.",
            });
          }

          return yield* publish(
            { ...input, extension: input.extension ?? ext },
            (copy) => fs.copyFile(source, copy),
          );
        }),
        create: Effect.fn("Store.create")(function* (input) {
          return yield* publish(input, (copy) => fs.writeFileString(copy, ""));
        }),
        home: base.pipe(
          Effect.catchTag("Missing", () => Effect.succeed(home)),
          Effect.withSpan("Store.home"),
        ),
        projects,
        list,
        path: Effect.fn("Store.path")(function* (input) {
          const dir = yield* directory(input.project);

          if (input.name === undefined) {
            return dir;
          }

          const file = path.join(dir, input.name);
          const info = yield* fs.lstat(file).pipe(failure(file));

          if (info.type !== "File") {
            return yield* new Invalid({
              message: `Expected an ordinary file: ${file}`,
            });
          }

          return file;
        }),
      });
    }),
  );

export const defaultLayer = Layer.unwrap(
  Effect.gen(function* () {
    const root = yield* Config.option(Config.String("DOKET_HOME"));

    if (Option.isSome(root)) return layer(root.value);

    const legacy = yield* Config.option(Config.String("ISSUE_HOME"));

    if (Option.isSome(legacy)) return layer(legacy.value);

    const path = yield* Path.Path;
    const home = yield* Config.NonEmptyString("HOME");

    return layer(path.join(home, "projects"));
  }),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]));

export * as Store from "./store.ts";
