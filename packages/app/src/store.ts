import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Predicate,
  Schedule,
  Schema,
} from "effect";
import type { PlatformError } from "effect/PlatformError";
import * as Filename from "./filename.ts";

const segment = /^(?!\.{1,2}$)[^/\\\p{Cc}]+$/u;

export const Project = Schema.String.check(
  Schema.isPattern(segment, {
    message: "Use a single project name without paths or control characters",
  }),
).pipe(Schema.brand("Project"));

export type Project = typeof Project.Type;

export const Name = Schema.String.check(
  Schema.isPattern(segment, {
    message: "Use a filename without directories or control characters",
  }),
).pipe(Schema.brand("Name"));

export type Name = typeof Name.Type;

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
    return `Already exists: ${this.path}. Choose another filename.`;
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

export interface Interface {
  readonly add: (input: {
    project: Project;
    source: string;
    description?: string;
  }) => Effect.Effect<string, Error>;
  readonly create: (
    input: { project: Project } & ({ name: Name } | Filename.Input),
  ) => Effect.Effect<string, Error>;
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

      const directory = Effect.fn("Store.directory")(function* (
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
      ) {
        const names = yield* fs.readDirectory(dir).pipe(failure(dir));

        return yield* Effect.filter(names, (name) =>
          fs.lstat(path.join(dir, name)).pipe(
            Effect.map((info) => info.type === type),
            // Entries can disappear between reading the directory and checking their type.
            Effect.catchReasons("PlatformError", {
              NotFound: () => Effect.succeed(false),
            }),
          ),
        );
      });

      // Lock the scan and link together: writers with different descriptions
      // would otherwise succeed at linking two different filenames for one number.
      const numbered = Effect.fnUntraced(function* (
        project: Project,
        copy: string,
        suffix: Filename.Suffix,
      ) {
        const key = Bun.hash(project.normalize("NFC").toLowerCase());
        const lock = path.join(yield* base, `.doket-\\${key}.lock`);
        const stage = path.dirname(copy);

        const acquire = fs.symlink(stage, lock).pipe(
          Effect.retry({
            while: (err) => Predicate.isTagged(err.reason, "AlreadyExists"),
            schedule: Schedule.spaced("20 millis"),
            times: 250,
          }),
          Effect.catchReasons("PlatformError", {
            AlreadyExists: () =>
              Effect.fail(
                new Invalid({
                  message: `Project is busy. Check for an active writer or a stale lock: ${lock}`,
                }),
              ),
          }),
        );

        return yield* Effect.acquireUseRelease(
          acquire,
          () =>
            Effect.gen(function* () {
              const dir = yield* directory(project, true);

              const name = yield* Filename.next(
                yield* entries(dir, "File"),
                suffix,
              );

              const file = path.join(dir, name);
              yield* fs.link(copy, file).pipe(failure(file));

              return file;
            }),
          () =>
            Effect.gen(function* () {
              if ((yield* fs.readLink(lock)) !== stage) {
                return yield* new Invalid({
                  message: `Project lock changed: ${lock}`,
                });
              }

              yield* fs.remove(lock);
            }),
        );
      });

      // Finish staging before creating a project so a failed copy leaves no empty directory.
      const publish = <E>(
        project: Project,
        name: Name | Filename.Input,
        write: (file: string) => Effect.Effect<void, E>,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const suffix = Predicate.isString(name)
              ? name
              : yield* Filename.prepare(name);

            yield* fs.makeDirectory(home, { recursive: true });

            const stage = yield* fs.makeTempDirectoryScoped({
              directory: yield* base,
              // A literal backslash is legal on Linux and macOS but cannot be
              // a Project. Concurrent commands cannot list or write into staging.
              prefix: ".doket-\\",
            });

            const copy = path.join(
              stage,
              Predicate.isString(suffix) ? suffix : "file",
            );

            yield* write(copy);

            if (!Predicate.isString(suffix)) {
              return yield* numbered(project, copy, suffix);
            }

            const file = path.join(yield* directory(project, true), suffix);
            // A hard link publishes the complete copy and fails if the name is taken.
            yield* fs.link(copy, file).pipe(failure(file));

            return file;
          }),
        );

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

          const name =
            input.description === undefined
              ? yield* Schema.decodeEffect(Name)(path.basename(source)).pipe(
                  Effect.mapError(
                    () =>
                      new Invalid({ message: `Invalid filename: ${source}` }),
                  ),
                )
              : {
                  description: input.description,
                  extension: path.extname(source),
                };

          const info = yield* fs.stat(source).pipe(failure(source));

          if (info.type !== "File") {
            return yield* new Invalid({
              message: `Expected a file: ${source}`,
            });
          }

          return yield* publish(input.project, name, (copy) =>
            fs.copyFile(source, copy),
          );
        }),
        create: Effect.fn("Store.create")(function* (input) {
          return yield* publish(
            input.project,
            "name" in input ? input.name : input,
            (copy) => fs.writeFileString(copy, ""),
          );
        }),
        home: base.pipe(Effect.catchTag("Missing", () => Effect.succeed(home))),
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
