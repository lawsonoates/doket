import { Name, Project } from "@doket/core/project";
import { BunServices } from "@effect/platform-bun";
import { expect, test } from "bun:test";
import { Array, Data, Effect, FileSystem, Option, Path, Stream } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
} from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { ChildProcess } from "effect/process";
import { Api, Missing, TooLarge } from "../src/api.ts";

class WorkerExitedBeforeReady extends Data.TaggedError(
  "WorkerExitedBeforeReady",
) {}

// Run the real stack under workerd with a disposable local R2 bucket.
const start = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "doket-cloud-" });
  const root = path.resolve(import.meta.dirname, "..");

  yield* fs.copyFile(
    path.join(root, "alchemy.run.ts"),
    path.join(cwd, "alchemy.run.ts"),
  );

  for (const dir of ["src", "node_modules"]) {
    yield* fs.symlink(path.join(root, dir), path.join(cwd, dir));
  }

  const token = crypto.randomUUID();

  const child = yield* ChildProcess.make(
    "bun",
    ["node_modules/.bin/alchemy", "dev", "--stage", "test", "--no-input"],
    {
      cwd,
      extendEnv: true,
      env: {
        ALCHEMY_HOME: cwd,
        DOKET_CLOUD_TOKEN: token,
        DO_NOT_TRACK: "1",
        NO_COLOR: "1",
      },
      killSignal: "SIGINT",
      forceKillAfter: "3 seconds",
    },
  );

  const url = yield* child.all.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((line) => /ready at (http:\/\/localhost:\d+)/u.exec(line)?.[1]),
    Stream.filter((value) => value !== undefined),
    Stream.runHead,
    Effect.timeout("60 seconds"),
  );

  if (Option.isNone(url)) {
    return yield* new WorkerExitedBeforeReady();
  }

  const api = HttpClient.mapRequest(
    yield* HttpClient.HttpClient,
    HttpClientRequest.bearerToken(token),
  );

  const client = yield* HttpApiClient.makeWith(Api, {
    httpClient: api,
    baseUrl: url.value,
  });

  return {
    root: `${url.value}/projects`,
    api,
    projects: client.projects,
  };
});

test(
  "private project files round-trip through the Worker and serialize concurrent writes",
  () =>
    Effect.gen(function* () {
      const { root, api, projects } = yield* start;
      const params = { project: Project.make("Japan trip") };
      const files = `${root}/Japan%20trip/files`;
      const bytes = new Uint8Array([0, 255, 32, 17]);

      const denied = yield* HttpClient.get(root);
      expect(denied.status).toBe(401);
      expect(denied.headers["www-authenticate"]).toBe("Bearer");
      expect(denied.headers["cache-control"]).toBe("private, no-store");
      expect(yield* denied.json).toEqual({ error: "Unauthorized" });
      expect((yield* HttpClient.get(`${root}/unknown`)).status).toBe(401);
      expect((yield* api.get(`${root}/unknown`)).status).toBe(404);
      expect(
        (yield* HttpClient.post(`${files}?description=unauthorized`)).status,
      ).toBe(401);
      const invalid = yield* api.post(`${files}?description=...`);
      expect(invalid.status).toBe(400);
      expect(yield* invalid.text).toContain("Include letters or numbers.");
      expect((yield* api.get(`${root}/a%2Fb/files`)).status).toBe(400);
      expect((yield* api.post(files)).status).toBe(400);
      expect(
        yield* Effect.flip(
          projects.add({
            params,
            query: { description: "oversized" },
            payload: new Uint8Array(5 * 1024 * 1024 + 1),
          }),
        ),
      ).toEqual(TooLarge.make({ error: "File exceeds 5 MiB" }));
      expect(yield* projects.list()).toEqual([]);
      expect(yield* Effect.flip(projects.files({ params }))).toEqual(
        Missing.make({ error: "Project not found" }),
      );

      const [saved, created] = yield* projects.add({
        params,
        query: { description: "Café in 東京", extension: "PDF" },
        payload: bytes,
        responseMode: "decoded-and-response",
      });

      expect(created.status).toBe(201);
      expect(saved).toEqual({
        project: params.project,
        name: Name.make("001.café-in-東京.PDF"),
      });

      const file = `${files}/${encodeURIComponent("001.café-in-東京.PDF")}`;
      const unsupported = yield* api.post(file);
      expect(unsupported.status).toBe(405);
      expect(unsupported.headers.allow).toBe("GET");
      expect((yield* HttpClient.post(file)).status).toBe(401);
      expect((yield* HttpClient.get(file)).status).toBe(401);
      expect((yield* api.get(`${files}/a%2Fb`)).status).toBe(400);
      expect((yield* api.get(`${files}/missing.md`)).status).toBe(404);

      yield* Effect.forEach(
        Array.range(1, 6),
        (index) =>
          api
            .post(files, {
              urlParams: { description: `note ${index}` },
            })
            .pipe(Effect.map((response) => expect(response.status).toBe(201))),
        { concurrency: "unbounded" },
      );

      expect(yield* projects.list()).toEqual([params.project]);

      const names = yield* projects.files({ params });

      expect(names[0]).toBe(saved.name);
      expect(names.slice(1).map((name) => name.slice(0, 3))).toEqual(
        Array.range(2, 7).map((i) => `00${i}`),
      );
      expect(
        names
          .slice(1)
          .map((name) => name.slice(4))
          .sort(),
      ).toEqual(Array.range(1, 6).map((i) => `note-${i}.md`));

      const [body, response] = yield* projects.read({
        params: saved,
        responseMode: "decoded-and-response",
      });

      expect(response.headers["content-type"]).toBe("application/octet-stream");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(yield* Stream.mkUint8Array(body)).toEqual(bytes);

      const other = yield* api.post(`${root}/Japan/files?description=Test`, {
        body: HttpBody.text("hello"),
      });

      expect(yield* other.json).toEqual({
        project: "Japan",
        name: "001.test.md",
      });
      expect(
        yield* (yield* api.get(`${root}/Japan/files/001.test.md`)).text,
      ).toBe("hello");
      expect(yield* projects.files({ params })).toEqual(names);
    }).pipe(
      Effect.scoped,
      Effect.provide([BunServices.layer, FetchHttpClient.layer]),
      Effect.runPromise,
    ),
  90000,
);
