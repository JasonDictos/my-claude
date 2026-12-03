// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// What a console may be called: anything a person would type, within the rename box's length.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME_MAX, freeName, nameOf } from "../src/consoles.ts";

test("words with spaces", () => expect(nameOf("fedora upgrade")).toBe("fedora upgrade"));
test("punctuation", () => expect(nameOf("db: prod (ro)")).toBe("db: prod (ro)"));
test("trimmed", () => expect(nameOf("  logs  ")).toBe("logs"));
test("the longest the box takes", () => expect(nameOf("x".repeat(NAME_MAX))).toBe("x".repeat(NAME_MAX)));
test("empty refused", () => expect(() => nameOf("   ")).toThrow());
test("longer than the box refused", () => expect(() => nameOf("x".repeat(NAME_MAX + 1))).toThrow());
test("control characters refused", () => expect(() => nameOf("a\tb")).toThrow());
test("the list's field separator refused", () => expect(() => nameOf("a<|>b")).toThrow());

// A console running a command of its own (a peer's shell): remembered, and running it again
// after tmux died. In a child of its own: Bun's children take the env the process started with,
// so only an env given at spawn keeps every tmux it runs on a private server.
test("a console's own command comes back with it", () => {
  const tmp = mkdtempSync(join(tmpdir(), "consoles-tmux-"));
  const env: Record<string, string> = { ...process.env as Record<string, string>, TMUX_TMPDIR: tmp, HOME: tmp, MY_CLAUDE_ROOT: join(tmp, "root"), MY_CLAUDE_NO_SHELL_ENV: "1" };
  delete env.TMUX; delete env.TMUX_PANE;
  const r = Bun.spawnSync(["bun", join(import.meta.dir, "consoles-tmux.ts")], { env, stdout: "pipe", stderr: "pipe" });
  expect(`${r.stdout}${r.stderr}`.trim()).toBe("ok");
});
test("a free name: the one asked for, else numbered", () => {
  expect(freeName("r1", [])).toBe("r1");
  expect(freeName("r1", ["r1", "r1 2"])).toBe("r1 3");
  expect(freeName("x".repeat(40), []).length).toBe(NAME_MAX);
});
