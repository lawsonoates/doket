import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Config, Effect } from "effect";
import type { Writer } from "./src/worker.ts";

const api = Cloudflare.Worker("Api", {
  main: "./src/worker.ts",
  compatibility: { date: "2026-10-26" },
  env: {
    FILES: Cloudflare.R2.Bucket("Files", { publicAccess: false }),
    WRITERS: Cloudflare.DurableObject<Writer>("Writer"),
    TOKEN: Config.Redacted("DOKET_CLOUD_TOKEN"),
  },
});

export type Env = Cloudflare.InferEnv<typeof api>;

export default Alchemy.Stack(
  "doket-cloud",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const worker = yield* api;

    return { url: worker.url };
  }),
);
