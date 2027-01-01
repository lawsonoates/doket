import * as Cloudflare from "@alchemy.run/cloudflare";
import { Name, type Project } from "@doket/core/project";
import { Effect, Option, Schema, Stream } from "effect";

export const Files = Cloudflare.R2.Bucket("Files", { publicAccess: false });

export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {}

export const unavailable = () => new Unavailable();

// A delimiter keeps nested objects out of both listings and numbering.
export const entries = (
  bucket: Cloudflare.R2.ReadBucketClient,
  prefix: string,
  select: (page: Cloudflare.R2.Objects) => readonly string[],
) =>
  Stream.paginate(undefined, (cursor: string | undefined) =>
    bucket.list({ prefix, delimiter: "/", cursor }).pipe(
      Effect.mapError(unavailable),
      Effect.map(
        (page) =>
          [
            select(page),
            page.truncated ? Option.some(page.cursor) : Option.none(),
          ] as const,
      ),
    ),
  );

export const names = (
  bucket: Cloudflare.R2.ReadBucketClient,
  project: Project,
) =>
  entries(bucket, `${project}/`, (page) =>
    page.objects.map((file) => file.key.slice(project.length + 1)),
  ).pipe(Stream.filter(Schema.is(Name)), Stream.runCollect);
