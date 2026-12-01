// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// What an agent made: the PR or repo a command created, read from the command and what it printed.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { madeBy, scanTranscript } from "../src/made.ts";

test("gh pr create: the PR it printed, with its title", () =>
  expect(madeBy(`gh pr create --draft --title "Fix the reactor" --body "x"`, "Creating draft pull request…\nhttps://github.com/acme/web/pull/12\n"))
    .toEqual([{ kind: "pr", url: "https://github.com/acme/web/pull/12", title: "Fix the reactor" }]));
test("a title in single quotes, and -t", () =>
  expect(madeBy(`cd x && gh pr create -t 'One thing' -b y`, "https://github.com/acme/web/pull/3")).toEqual([{ kind: "pr", url: "https://github.com/acme/web/pull/3", title: "One thing" }]));
test("no title given: none", () =>
  expect(madeBy("gh pr create --fill", "https://github.com/acme/web/pull/4")).toEqual([{ kind: "pr", url: "https://github.com/acme/web/pull/4" }]));
test("gh repo create: the repo", () =>
  expect(madeBy("gh repo create acme/tools --private", "✓ Created repository acme/tools on GitHub\n  https://github.com/acme/tools\n")).toEqual([{ kind: "repo", url: "https://github.com/acme/tools" }]));
test("a PR only mentioned is not made", () => expect(madeBy("gh pr view 12", "https://github.com/acme/web/pull/12")).toEqual([]));
test("a create that failed made nothing", () => expect(madeBy("gh pr create --fill", "a pull request for branch x already exists")).toEqual([]));

test("a conversation: what its gh pr create calls printed", () => {
  const dir = mkdtempSync(join(tmpdir(), "made-"));
  const f = join(dir, "s1.jsonl");
  const line = (o: object) => JSON.stringify(o);
  writeFileSync(f, [
    line({ type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "gh pr view 7" } }] } }),
    line({ type: "user", timestamp: "2026-12-01T10:00:01.000Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "https://github.com/acme/web/pull/7" }] } }),
    line({ type: "assistant", timestamp: "2026-12-01T10:01:00.000Z", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: 'gh pr create --title "Two" --body b' } }] } }),
    line({ type: "user", timestamp: "2026-12-01T10:01:05.000Z", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "https://github.com/acme/web/pull/8" }] }] } }),
    "not json",
  ].join("\n"));
  expect(scanTranscript(f)).toEqual([{ kind: "pr", url: "https://github.com/acme/web/pull/8", title: "Two", session: "s1", when: Date.parse("2026-12-01T10:01:05.000Z") }]);
});
