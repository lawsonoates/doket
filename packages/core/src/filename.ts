import {
  Array,
  BigInt,
  Effect,
  flow,
  Iterable,
  Option,
  Order,
  pipe,
  Schema,
  SchemaGetter,
  String,
} from "effect";

export class InvalidFilename extends Schema.TaggedError<
  InvalidFilename,
  { readonly brand: unique symbol }
>()("InvalidFilename", {
  message: Schema.String,
}) {}

export interface Input {
  readonly description: string;
  readonly extension?: string;
}

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).byteLength;
const limits = { description: 120, filename: 255 };

// A word must start with a letter or number. Combining marks can follow it.
const normalize = flow(
  String.normalize("NFC"),
  String.toLowerCase,
  String.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu),
  Option.match({ onNone: () => "", onSome: Array.join("-") }),
);

const Description = Schema.String.check(
  Schema.makeFilter((text) => {
    const size = bytes(text);

    if (size === 0 || size > limits.description) {
      const hint =
        size === 0
          ? "Include letters or numbers."
          : "Use a shorter description.";

      return `Normalized description is ${size} UTF-8 bytes (required: 1–${limits.description}). ${hint}`;
    }

    return normalize(text) === text;
  }),
).pipe(Schema.brand("Description"));

const Extension = Schema.String.check(
  Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_+-]*$/u, {
    message: "Use a file extension such as md, csv or pdf.",
  }),
).pipe(Schema.brand("Extension"));

interface Suffix {
  readonly description: typeof Description.Type;
  readonly extension: typeof Extension.Type;
}

// Skip unrelated names before stat. The full schema still decides what counts.
export const candidate = (name: string) => /^[0-9]+\./u.test(name);

const Prefix = Schema.String.check(Schema.isPattern(/^[0-9]{3,}$/u)).pipe(
  Schema.decodeTo(Schema.BigInt.check(Schema.isGreaterThanBigInt(0n)), {
    decode: SchemaGetter.BigInt(),
    encode: SchemaGetter.String<bigint>().pipe(
      SchemaGetter.map(String.padStart(3, "0")),
    ),
  }),
);

const Filename = Schema.String.check(
  Schema.makeFilter((text) => {
    const size = bytes(text);

    return (
      size <= limits.filename ||
      `Filename is ${size} UTF-8 bytes (limit: ${limits.filename}). Use a shorter name.`
    );
  }),
).pipe(
  Schema.decodeTo(
    Schema.TemplateLiteralParser([Prefix, ".", Description, ".", Extension]),
  ),
);

const invalid = (error: Schema.SchemaError) =>
  new InvalidFilename({ message: error.message });

const description = flow(normalize, Schema.decodeEffect(Description));

const extension = flow(
  String.replace(/^\./u, ""),
  Schema.decodeEffect(Extension),
);

const encode = Schema.encodeEffect(Filename);

const format = (value: bigint, suffix: Suffix) =>
  encode([value, ".", suffix.description, ".", suffix.extension]);

export const prepare = Effect.fnUntraced(function* (input: Input) {
  const suffix = {
    description: yield* description(input.description),
    extension: yield* extension(input.extension ?? "md"),
  };

  // Check the shortest prefix before staging, then check the actual number under the lock.
  yield* format(1n, suffix);

  return suffix;
}, Effect.mapError(invalid));

const parse = flow(
  String.normalize("NFC"),
  Schema.decodeOption(Filename),
  Option.map(([value]) => value),
);

export const next = (names: readonly string[], suffix: Suffix) => {
  const highest = pipe(
    names,
    Iterable.map(parse),
    Option.reduceCompact(0n, BigInt.max),
  );

  return format(BigInt.increment(highest), suffix).pipe(
    Effect.mapError(invalid),
  );
};

const order = Order.Struct({
  number: Order.combine(
    Order.mapInput(Order.Boolean, Option.isNone<bigint>),
    Option.makeOrder(Order.BigInt),
  ),
  name: Order.String,
});

// Parse each name once, keeping the original spelling for display and ties.
export const sort = <A extends string>(names: readonly A[]) =>
  pipe(
    names,
    Array.map((name) => ({ name, number: parse(name) })),
    Array.sort(order),
    Array.map(({ name }) => name),
  );
