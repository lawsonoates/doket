import { Schema } from "effect";

const segment = /^(?!\.{1,2}$)[^/\\\p{Cc}]+$/u;

export const Project = Schema.String.check(
  Schema.isPattern(segment, {
    message: "Use a single project name without paths or control characters",
  }),
).pipe(Schema.brand("Project"));

export type Project = typeof Project.Type;

export const Name = Schema.String.check(
  Schema.isPattern(segment, {
    message: "Use a filename without directories or control characters",
  }),
).pipe(Schema.brand("Name"));

export type Name = typeof Name.Type;
