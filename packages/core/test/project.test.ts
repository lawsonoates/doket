import { Name, Project } from "@doket/core/project";
import { expect, test } from "bun:test";
import { Schema } from "effect";

test("projects and filenames accept a single ordinary path segment", () => {
  expect(Schema.is(Project)("Japan trip")).toBe(true);
  expect(Schema.is(Name)("Plan V2.PDF")).toBe(true);

  for (const value of ["", ".", "..", "a/b", "a\\b", "a\nb"]) {
    expect(Schema.is(Project)(value)).toBe(false);
    expect(Schema.is(Name)(value)).toBe(false);
  }
});
