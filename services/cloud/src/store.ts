import * as Filename from "@doket/core/filename";
import { Name, Project } from "@doket/core/project";
import { Context, Effect, Option, Schema, Stream } from "effect";
import type { Env } from "../alchemy.run.ts";

export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {}

export class Exists extends Schema.TaggedError<
  Exists,
  { readonly brand: unique symbol }
>()("Exists", {}) {}

const Failure = Schema.Union([Filename.InvalidFilename, Exists, Unavailable]);

export type Error = typeof Failure.Type;

// Durable Object RPC needs plain data; restore typed failures on the Worker side.
export const Result = Schema.toCodecJson(Schema.Result(Name, Failure));

const unavailable = () => new Unavailable();

// A delimiter keeps nested objects out of both listings and numbering.
const entries = (
  bucket: R2Bucket,
  prefix: string,
  select: (page: R2Objects) => readonly string[],
) =>
  Stream.paginate(undefined, (cursor: string | undefined) =>
    Effect.tryPromise({
      try: () => bucket.list({ prefix, delimiter: "/", cursor }),
      catch: unavailable,
    }).pipe(
      Effect.map(
        (page) =>
          [
            select(page),
            page.truncated ? Option.some(page.cursor) : Option.none(),
          ] as const,
      ),
    ),
  );

const names = (bucket: R2Bucket, project: Project) =>
  entries(bucket, `${project}/`, (page) =>
    page.objects.map((file) => file.key.slice(project.length + 1)),
  ).pipe(Stream.filter(Schema.is(Name)), Stream.runCollect);

export const write = Effect.fn("Store.write")(function* (
  bucket: R2Bucket,
  project: Project,
  input: Filename.Input,
  body: ArrayBuffer,
) {
  const suffix = yield* Filename.prepare(input);
  const files = yield* names(bucket, project);
  const name = yield* Filename.next(files.filter(Filename.candidate), suffix);

  const saved = yield* Effect.tryPromise({
    try: () =>
      bucket.put(`${project}/${name}`, body, {
        onlyIf: { etagDoesNotMatch: "*" },
      }),
    catch: unavailable,
  });

  if (!saved) return yield* new Exists();

  return Name.make(name);
});

export const make = (env: Pick<Env, "FILES" | "WRITERS">) => ({
  projects: entries(env.FILES, "", (page) => page.delimitedPrefixes).pipe(
    Stream.map((prefix) => prefix.slice(0, -1)),
    Stream.filter(Schema.is(Project)),
    Stream.runCollect,
    Effect.withSpan("Store.projects"),
  ),
  list: Effect.fn("Store.list")(function* (project: Project) {
    return Filename.sort(yield* names(env.FILES, project));
  }),
  read: Effect.fn("Store.read")(function* (project: Project, name: Name) {
    const file = yield* Effect.tryPromise({
      try: () => env.FILES.get(`${project}/${name}`),
      catch: unavailable,
    });

    return Option.fromNullishOr(file?.body);
  }),
  add: Effect.fn("Store.add")(function* (
    project: Project,
    input: Filename.Input,
    body: ArrayBuffer,
  ) {
    const response = yield* Effect.tryPromise({
      try: (): PromiseLike<typeof Result.Encoded> =>
        env.WRITERS.getByName(project).add(project, input, body),
      catch: unavailable,
    });

    const result = yield* Schema.decodeEffect(Result)(response).pipe(
      Effect.mapError(unavailable),
    );

    return yield* Effect.fromResult(result);
  }),
});

export class Service extends Context.Service<
  Service,
  ReturnType<typeof make>
>()("doket/CloudStore") {}
