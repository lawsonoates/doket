import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Filename from "@doket/core/filename";
import { Name, type Project } from "@doket/core/project";
import { Effect, Schema } from "effect";
import { Files, Unavailable, names, unavailable } from "./bucket.ts";
import type { Interface } from "./store.ts";

export class Exists extends Schema.TaggedError<
  Exists,
  { readonly brand: unique symbol }
>()("Exists", {}) {}

const write = Effect.fn("Store.write")(function* (
  bucket: Cloudflare.R2.ReadWriteBucketClient,
  project: Project,
  input: Filename.Input,
  body: ArrayBuffer,
) {
  const suffix = yield* Filename.prepare(input);
  const files = yield* names(bucket, project);
  const name = yield* Filename.next(files.filter(Filename.candidate), suffix);

  const saved = yield* bucket
    .put(`${project}/${name}`, body, {
      onlyIf: { etagDoesNotMatch: "*" },
    })
    .pipe(Effect.mapError(unavailable));

  if (!saved) return yield* new Exists();

  return Name.make(name);
});

type Rpc = Pick<Interface, "add">;

export class Writer extends Cloudflare.DurableObject<Writer, Rpc>()("Writer", {
  errors: [Filename.InvalidFilename, Exists, Unavailable],
}) {}

export const writer = Writer.make(
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Files);
    const state = yield* Cloudflare.DurableObjectState;

    // Keep numbering and creation in one gate per project. Expected failures
    // must leave the gate successfully so workerd doesn't reset the object.
    return {
      add: (project, input, body) =>
        state
          .blockConcurrencyWhile(() =>
            Effect.result(write(bucket, project, input, body)),
          )
          .pipe(Effect.flatMap(Effect.fromResult)),
    } satisfies Rpc;
  }).pipe(
    Effect.map(Effect.succeed),
    Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
  ),
);
