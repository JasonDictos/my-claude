// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Registries: an agent's commands take, give back and make things in them; scripts do the taking.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "registries-"));
process.env.MY_CLAUDE_ROOT = root;
const reg = await import("../src/registries.ts");
const claims = await import("../src/claims.ts");
const box = { kind: "box", take: ["make reserve-box target=(?:(\\w+)/)?(\\w+)"], give: ["make free-box target=(?:\\w+/)?(\\w+)"], open: "http://{id}.lab:8080/" };
const a = { project: "web", repo: "api", path: "/src/web/api" }, b = { project: "ops", repo: "tools", path: "/src/ops/tools" };

test("a command taking a box claims it before it runs: id the last group, title the first", () => {
  expect(reg.onCommand("pre", [box], a, "cd x && make reserve-box target=east/b7")).toEqual({});
  const c = claims.claims("box")[0];
  expect([c.id, c.title, claims.who(c)]).toEqual(["b7", "east", "web/api"]);
});
test("another agent's command for it is refused, naming the holder and where to ask", () => {
  const r = reg.onCommand("pre", [box], b, "make reserve-box target=east/b7");
  expect(r.refused).toContain("web/api");
  expect(r.refused).toContain("/src/web/api");
});
test("given back after the command that frees it ran; then the other may take it", () => {
  reg.onCommand("post", [box], a, "make free-box target=east/b7");
  expect(claims.claims("box")).toEqual([]);
  expect(reg.onCommand("pre", [box], b, "make reserve-box target=b7")).toEqual({});
});
test("an acquire script that refuses leaves nothing claimed, and its words are the reason", () => {
  const strict = { ...box, kind: "strict", acquire: "echo \"$MC_ID is out for repair ($MC_HOLDER)\"; exit 1" };
  const r = reg.acquire(strict, "b9", a);
  expect(r.ok).toBe(false);
  expect(!r.ok && r.why).toContain("b9 is out for repair (my-claude web/api)");
  expect(claims.claims("strict")).toEqual([]);
});
test("a PR made is recorded as the agent's, with its title; a PR only looked at is not", () => {
  const pr = reg.BUILTIN.find((r) => r.kind === "pr")!;
  reg.onCommand("post", [pr], a, "gh pr view 7", "https://github.com/acme/web/pull/7");
  reg.onCommand("post", [pr], a, `gh pr create --title "Ship it" --body x`, "Creating…\nhttps://github.com/acme/web/pull/42\n");
  expect(claims.claims("pr").map((c) => [c.id, c.title, claims.who(c)])).toEqual([["https://github.com/acme/web/pull/42", "Ship it", "web/api"]]);
});
test("what the window opens: the id, or the id's named parts, in the registry's URL", () => {
  expect(reg.openUrl("pr", "https://github.com/acme/web/pull/42")).toBe("https://github.com/acme/web/pull/42");
  expect(reg.openUrl("branch", "acme/web:topic/x")).toBe("https://github.com/acme/web/tree/topic/x");
});
test("the hook's shell test: a plain run of each pattern, nothing shorter than 3", () => {
  expect(reg.literalOf("make reserve-box target=(?:(\\w+)/)?(\\w+)")).toBe("make reserve-box target=");
  expect(reg.literalOf("\\bgh\\s+pr\\s+create\\b")).toBe("create");
  const line = reg.hookLine("pre", [box], "/opt/mc/bin/my-claude", "web", "api")!;
  expect(line).toContain("*'make reserve-box target='*");
  expect(line).toContain("_registry pre web api");
  expect(reg.hookLine("pre", [{ kind: "none" }], "x", "p", "r")).toBeNull();
});
test("a conversation's Bash calls, in order, each with what it printed", () => {
  const f = join(root, "s1.jsonl");
  const line = (o: object) => JSON.stringify(o);
  writeFileSync(f, [
    line({ type: "assistant", timestamp: "2026-12-01T10:01:00.000Z", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "gh pr create --title Two" } }] } }),
    line({ type: "user", timestamp: "2026-12-01T10:01:05.000Z", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "https://github.com/acme/web/pull/8" }] }] } }),
    "not json",
  ].join("\n"));
  expect(reg.bashCalls(f)).toEqual([{ command: "gh pr create --title Two", output: "https://github.com/acme/web/pull/8", when: Date.parse("2026-12-01T10:01:05.000Z"), session: "s1" }]);
});
