import { Name, Project } from "@doket/core/project";
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
} from "effect/http-api";

// Keep the wire format { error: string } and give typed clients a tag per status.
const problem = <const Tag extends string>(tag: Tag, status: number) =>
  Schema.Struct({
    _tag: Schema.tagDefaultOmit(tag),
    error: Schema.String,
  }).pipe(HttpApiSchema.status(status));

export const Invalid = problem("Invalid", 400);
export const Unauthorized = problem("Unauthorized", 401);
export const Missing = problem("Missing", 404);
export const Conflict = problem("Conflict", 409);
export const LengthRequired = problem("LengthRequired", 411);
export const TooLarge = problem("TooLarge", 413);
export const Unavailable = problem("Unavailable", 503);

export class Authorization extends HttpApiMiddleware.Service<Authorization>()(
  "doket/Authorization",
  { security: { bearer: HttpApiSecurity.bearer }, error: Unauthorized },
) {}

export class Validation extends HttpApiMiddleware.Service<Validation>()(
  "doket/Validation",
  { error: Invalid },
) {}

const encoder = new TextEncoder();

const project = Project.check(
  Schema.makeFilter((id) => encoder.encode(id).length <= 255),
);

const projects = HttpApiGroup.make("projects")
  .add(
    HttpApiEndpoint.get("list", "/projects", {
      success: Schema.Array(Project),
      error: Unavailable,
    }),
    HttpApiEndpoint.get("files", "/projects/:project/files", {
      params: { project },
      success: Schema.Array(Name),
      error: [Missing, Unavailable],
    }),
    HttpApiEndpoint.get("read", "/projects/:project/files/:name", {
      params: { project, name: Name },
      success: HttpApiSchema.StreamUint8Array(),
      error: [Missing, Unavailable],
    }),
    HttpApiEndpoint.post("add", "/projects/:project/files", {
      params: { project },
      query: {
        description: Schema.String,
        extension: Schema.optional(Schema.String),
      },
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: Schema.Struct({ project, name: Name }).pipe(
        HttpApiSchema.status(201),
      ),
      error: [Conflict, LengthRequired, TooLarge, Unavailable],
    }),
  )
  .middleware(Validation)
  .middleware(Authorization);

export const Api = HttpApi.make("doket").add(projects);
