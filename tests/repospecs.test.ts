// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// A line of repos, as the New project and Add repos dialogs take it: one spec per repo.
import { expect, test } from "bun:test";
import { splitRepoSpecs } from "../src/core.ts";

test("flags bind to the repo before them", () =>
  expect(splitRepoSpecs("libfoo --branch dev ../x --name y --port 8080")).toEqual(["libfoo --branch dev", "../x --name y --port 8080"]));
// read before anything is made: an option it does not know is no repo to clone after the others
test("an option no repo takes is refused, naming the ones there are", () =>
  expect(() => splitRepoSpecs("EENCloud/archiver --staging")).toThrow("unknown option '--staging' (a repo takes --branch, --name or --port)"));
test("a lone dash word too", () => expect(() => splitRepoSpecs("-x archiver")).toThrow("unknown option '-x'"));
test("an agent's start_project with such a line leaves no project behind", async () => {
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { startProject } = await import("../src/core.ts");
  const { PROJECTS } = await import("../src/store.ts");
  await expect(startProject({ name: "half-made", repos: ["acme/web --staging"], workOrder: "w" })).rejects.toThrow("unknown option '--staging'");
  expect(existsSync(join(PROJECTS, "half-made"))).toBe(false);
});
