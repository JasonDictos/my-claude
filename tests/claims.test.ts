// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Claims: one holder at a time for a PR, a branch or a node, shared by every session here.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "claims-"));
process.env.MY_CLAUDE_ROOT = root;
const c = await import("../src/claims.ts");
const a = { project: "web", repo: "api", path: "/src/web/api" }, b = { project: "ops", repo: "tools", path: "/src/ops/tools" };

test("the first claim wins and says so", () => {
  const r = c.claim({ kind: "node", id: "n1", ...a, note: "soak test" });
  expect(r.ok).toBe(true);
  expect(r.held.repo).toBe("api");
});
test("another holder is refused, told who holds it and how to ask", () => {
  const r = c.claim({ kind: "node", id: "n1", ...b });
  expect(r.ok).toBe(false);
  expect(r.held.project).toBe("web");
  expect(c.refusal(r.held)).toContain("web/api");
  expect(c.refusal(r.held)).toContain("/src/web/api");
  expect(c.refusal(r.held)).toContain("soak test");
});
test("the holder claiming again is fine", () => expect(c.claim({ kind: "node", id: "n1", ...a }).ok).toBe(true));
test("only the holder releases it", () => {
  expect(() => c.release("node", "n1", b)).toThrow(/web\/api/);
  expect(c.claims("node").map((x) => x.id)).toEqual(["n1"]);
});
test("a handover gives it to the other holder in one step", () => {
  c.handover("node", "n1", a, b);
  expect(c.claims("node")[0].project).toBe("ops");
  expect(() => c.handover("node", "n1", a, b)).toThrow(/ops\/tools/); // no longer a's to give
});
test("released, it is free for anyone", () => {
  c.release("node", "n1", b);
  expect(c.claims("node")).toEqual([]);
  expect(c.claim({ kind: "node", id: "n1", ...a }).ok).toBe(true);
});
test("the history says who did what, in order", () => {
  const h = c.history().filter((e) => e.id === "n1").map((e) => `${e.op} ${e.project}/${e.repo}`);
  expect(h).toEqual(["claim web/api", "handover ops/tools", "release ops/tools", "claim web/api"]);
});
test("of eight processes claiming at once, exactly one wins", async () => {
  const code = `const c = await import(${JSON.stringify(join(import.meta.dir, "../src/claims.ts"))}); console.log(c.claim({ kind: "node", id: "race", project: "p" + process.argv[1], repo: "r" }).ok)`;
  const runs = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    new Response(Bun.spawn(["bun", "-e", code, String(i)], { env: { ...process.env, MY_CLAUDE_ROOT: root }, stdout: "pipe" }).stdout).text()));
  expect(runs.map((r) => r.trim()).filter((r) => r === "true").length).toBe(1);
});
