import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Filename from "@doket/core/filename";
import { type Name, Project } from "@doket/core/project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import {
  Files,
  type Unavailable,
  entries,
  names,
  unavailable,
} from "./bucket.ts";
import { type Exists, Writer, writer } from "./writer.ts";

export type Error = Filename.InvalidFilename | Exists | Unavailable;

export interface Interface {
  readonly projects: Effect.Effect<
    readonly Project[],
    Unavailable,
    RuntimeContext
  >;
  readonly list: (
    project: Project,
  ) => Effect.Effect<readonly Name[], Unavailable, RuntimeContext>;
  readonly read: (
    project: Project,
    name: Name,
  ) => Effect.Effect<
    Option.Option<ReadableStream<Uint8Array>>,
    Unavailable,
    RuntimeContext
  >;
  readonly add: (
    project: Project,
    input: Filename.Input,
    body: ArrayBuffer,
  ) => Effect.Effect<Name, Error, RuntimeContext>;
}

/**
 * Alchemy requires storage operations to run at request time, never during planning.
 * @effect-expect-leaking RuntimeContext
 */
export class Service extends Context.Service<Service, Interface>()(
  "doket/CloudStore",
) {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadBucket(Files);
    const writers = yield* Writer;

    const projects = entries(bucket, "", (page) => page.delimitedPrefixes).pipe(
      Stream.map((prefix) => prefix.slice(0, -1)),
      Stream.filter(Schema.is(Project)),
      Stream.runCollect,
      Effect.withSpan("Store.projects"),
    );

    const list = Effect.fn("Store.list")(function* (project: Project) {
      return Filename.sort(yield* names(bucket, project));
    });

    const read = Effect.fn("Store.read")(function* (
      project: Project,
      name: Name,
    ) {
      const file = yield* bucket
        .get(`${project}/${name}`)
        .pipe(Effect.mapError(unavailable));

      return file
        ? Option.some(file.readable ?? Stream.toReadableStream(file.body))
        : Option.none();
    });

    const add = Effect.fn("Store.add")(function* (
      project: Project,
      input: Filename.Input,
      body: ArrayBuffer,
    ) {
      return yield* writers
        .getByName(project)
        .add(project, input, body)
        .pipe(
          Effect.mapError((err) =>
            err instanceof Cloudflare.RpcCallError ? unavailable() : err,
          ),
        );
    });

    return Service.of({ projects, list, read, add });
  }),
);

export const defaultLayer = layer.pipe(
  Layer.provide([Cloudflare.R2.ReadBucketBinding, writer]),
);

export * as Store from "./store.ts";
