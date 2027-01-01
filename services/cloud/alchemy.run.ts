import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import api from "./src/worker.ts";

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
