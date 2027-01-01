import type * as Filename from "@doket/core/filename";
import type { Project } from "@doket/core/project";
import { DurableObject } from "cloudflare:workers";
import {
  Array,
  ByteSize,
  Context,
  Effect,
  Function,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import {
  FindMyWay,
  HttpMethod,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import {
  HttpApiBuilder,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";
import type { Env } from "../alchemy.run.ts";
import * as Cloud from "./api.ts";
import { Store } from "./store.ts";

// One instance per project. Two descriptions can have different R2 keys
// while competing for the same number.
export class Writer extends DurableObject<{ FILES: R2Bucket }> {
  add(project: Project, input: Filename.Input, body: ArrayBuffer) {
    return this.ctx.blockConcurrencyWhile(() =>
      Store.write(this.env.FILES, project, input, body).pipe(
        Effect.result,
        Effect.flatMap(Schema.encodeEffect(Store.Result)),
        Effect.runPromise,
      ),
    );
  }
}

const Token = Context.Reference<Redacted.Redacted<string>>("doket/Token", {
  defaultValue: () => Redacted.make(""),
});

const encoder = new TextEncoder();
const limit = ByteSize.mebibytes(5);

const unavailable = () =>
  Cloud.Unavailable.make({ error: "Storage unavailable" });

const authorize = Effect.fn("Cloud.authorize")(function* (
  credential: Redacted.Redacted<string>,
) {
  const token = Redacted.value(yield* Token);
  const expected = encoder.encode(token);
  const actual = encoder.encode(Redacted.value(credential));

  if (
    !token.trim() ||
    actual.length !== expected.length ||
    !crypto.subtle.timingSafeEqual(actual, expected)
  ) {
    return yield* Effect.fail(
      Cloud.Unauthorized.make({ error: "Unauthorized" }),
    );
  }
});

const authorization = Layer.succeed(Cloud.Authorization, {
  bearer: (next, { credential }) => Effect.andThen(authorize(credential), next),
});

const validation = HttpApiMiddleware.layerSchemaErrorTransform(
  Cloud.Validation,
  (err) =>
    err.kind === "Body" || err.kind === "ResponseHeaders"
      ? Effect.fail(err)
      : Effect.fail(
          Cloud.Invalid.make({ error: "Invalid project, filename or query" }),
        ),
);

const handlers = HttpApiBuilder.group(
  Cloud.Api,
  "projects",
  Effect.fn(function* (group) {
    const store = yield* Store.Service;

    return (
      group
        .handle("list", () => store.projects.pipe(Effect.mapError(unavailable)))
        .handle(
          "files",
          Effect.fn(function* ({ params }) {
            const files = yield* store
              .list(params.project)
              .pipe(Effect.mapError(unavailable));

            if (!files.length) {
              return yield* Effect.fail(
                Cloud.Missing.make({ error: "Project not found" }),
              );
            }

            return files;
          }),
        )
        .handle(
          "read",
          Effect.fn(function* ({ params }) {
            const body = yield* store
              .read(params.project, params.name)
              .pipe(Effect.mapError(unavailable));

            if (Option.isNone(body)) {
              return yield* Effect.fail(
                Cloud.Missing.make({ error: "File not found" }),
              );
            }

            // Pass the R2 stream straight through workerd without copying chunks.
            return HttpServerResponse.raw(body.value, {
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Content-Type-Options": "nosniff",
              },
            });
          }),
        )
        // Read bytes regardless of Content-Type, including empty notes. Bound the
        // body before calling the writer so a slow upload never holds its lock.
        .handleRaw(
          "add",
          Effect.fn(function* ({ params, query, request }) {
            if (
              !request.headers["content-length"] &&
              request.source instanceof Request &&
              request.source.body
            ) {
              return yield* Effect.fail(
                Cloud.LengthRequired.make({ error: "Content-Length required" }),
              );
            }

            const body = yield* request.arrayBuffer.pipe(
              Effect.provideService(HttpServerRequest.MaxBodySize, limit),
              Effect.mapError((err) =>
                Predicate.isTagged(err.reason, "RequestParseError") &&
                err.reason.reason === "BodyTooLarge"
                  ? Cloud.TooLarge.make({ error: "File exceeds 5 MiB" })
                  : Cloud.Invalid.make({ error: "Invalid upload" }),
              ),
            );

            const name = yield* store.add(params.project, query, body).pipe(
              Effect.catchTags({
                Exists: () =>
                  Effect.fail(
                    Cloud.Conflict.make({ error: "File already exists" }),
                  ),
                InvalidFilename: (err) =>
                  Effect.fail(Cloud.Invalid.make({ error: err.message })),
                Unavailable: () => Effect.fail(unavailable()),
              }),
            );

            return { project: params.project, name };
          }),
        )
    );
  }),
).pipe(Layer.provide([authorization, validation]));

const privacy = HttpRouter.middleware((next) =>
  Effect.map(next, (response) => {
    const result = HttpServerResponse.setHeader(
      response,
      "Cache-Control",
      "private, no-store",
    );

    return result.status === 401
      ? HttpServerResponse.setHeader(result, "WWW-Authenticate", "Bearer")
      : result;
  }),
);

// Authenticate unmatched requests before disclosing paths or allowed methods.
const fallback = (response: HttpServerResponse.HttpServerResponse) =>
  HttpApiBuilder.securityDecode(HttpApiSecurity.bearer).pipe(
    Effect.flatMap(authorize),
    Effect.match({
      onFailure: ({ error }) =>
        HttpServerResponse.jsonUnsafe({ error }, { status: 401 }),
      onSuccess: () => response,
    }),
  );

const endpoints = Object.values(Cloud.Api.groups.projects.endpoints);

const paths = Array.groupBy(endpoints, (endpoint) => endpoint.path);

const unsupported = Object.values(paths).flatMap((group) => {
  const allowed = group.map((endpoint) => endpoint.method);

  const response = fallback(
    HttpServerResponse.jsonUnsafe(
      { error: "Method not allowed" },
      { status: 405, headers: { Allow: allowed.join(", ") } },
    ),
  );

  return Array.difference([...HttpMethod.all], allowed).map((method) =>
    HttpRouter.route(method, group[0].path, response),
  );
});

const missing = fallback(
  HttpServerResponse.jsonUnsafe({ error: "Not found" }, { status: 404 }),
);

const routes = HttpApiBuilder.layer(Cloud.Api).pipe(
  Layer.provide(handlers),
  Layer.merge(
    HttpRouter.addAll([...unsupported, HttpRouter.route("*", "/*", missing)]),
  ),
  Layer.provide([privacy.layer, HttpServer.layerServices]),
);

// Cloudflare reuses the bindings object across requests in the same environment.
const app = Function.memoize((env: Env) =>
  HttpRouter.toWebHandler(routes.pipe(Layer.provide(Store.defaultLayer(env))), {
    disableLogger: true,
    routerConfig: { ...FindMyWay.strictConfig, maxParamLength: 1024 },
  }),
);

export default {
  fetch: (request: Request, env: Env) =>
    app(env).handler(
      request,
      Context.make(Token, Redacted.make(env.TOKEN ?? "")),
    ),
};
