import { dlopen, read } from "bun:ffi";
import { Effect, type FileSystem, Predicate, Schedule, Schema } from "effect";
import { systemError } from "effect/PlatformError";

const mac = process.platform === "darwin";
const exclusive = 2; // LOCK_EX
const nonblocking = 4; // LOCK_NB
const busy = mac ? 35 : 11; // EWOULDBLOCK
const flock = { args: ["i32", "i32"], returns: "i32" } as const;
const errno = { returns: "ptr" } as const;

// Stagger competing writers so they don't all retry at the same instant.
const schedule = Schedule.spaced("20 millis").pipe(
  Schedule.jittered,
  Schedule.upTo({ duration: "5 seconds" }),
);

// The Bun implementation exposes fd, but the portable Effect File type doesn't.
const descriptor = Schema.is(Schema.Struct({ fd: Schema.Int }));

// The kernel releases flock when Effect closes the directory or the process dies.
export const lock = Effect.fn("Store.lock")(function* (
  fs: FileSystem.FileSystem,
  dir: string,
) {
  const file = yield* fs.open(dir, { noFollow: true });

  const error = (description: string, tag: "Busy" | "Unknown" = "Unknown") =>
    systemError({
      _tag: tag,
      module: "FileSystem",
      method: "flock",
      pathOrDescriptor: dir,
      description,
    });

  if (!descriptor(file)) {
    return yield* error("Directory descriptor unavailable");
  }

  const lib = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        mac
          ? dlopen("/usr/lib/libSystem.B.dylib", { flock, __error: errno })
          : dlopen("libc.so.6", { flock, __errno_location: errno }),
      catch: (cause) => error(`Cannot load flock: ${String(cause)}`),
    }),
    (lib) => Effect.sync(() => lib.close()),
  );

  const api = lib.symbols;
  const ptr = "__error" in api ? api.__error() : api.__errno_location();

  if (ptr === null) return yield* error("Cannot read errno");

  // Never block the Bun thread: another fiber may be holding the lock.
  yield* Effect.suspend(() => {
    if (api.flock(file.fd, exclusive | nonblocking) === 0) return Effect.void;

    const code = read.i32(ptr);

    return Effect.fail(
      code === busy
        ? error("Project is busy. Try again.", "Busy")
        : error(`Cannot lock project (errno ${code})`),
    );
  }).pipe(
    Effect.retry({
      while: (err) => Predicate.isTagged(err.reason, "Busy"),
      schedule,
    }),
  );
});
