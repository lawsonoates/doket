import * as Filename from "@doket/core/filename";
import { expect, test } from "bun:test";
import { Effect } from "effect";

test("generated names round-trip through numbering and sorting", async () => {
  const suffix = await Effect.runPromise(
    Filename.prepare({ description: "Cafe\u0301 in 東京", extension: ".PDF" }),
  );

  const first = await Effect.runPromise(Filename.next([], suffix));

  const next = await Effect.runPromise(
    Filename.next([first, "999.previous.md", "1001.invalid--name.md"], suffix),
  );

  expect(first).toBe("001.café-in-東京.PDF");
  expect(next).toBe("1000.café-in-東京.PDF");
  expect(Filename.sort(["README", next, "999.previous.md", first])).toEqual([
    first,
    "999.previous.md",
    next,
    "README",
  ]);
});
