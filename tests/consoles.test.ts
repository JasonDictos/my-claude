// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// What a console may be called: anything a person would type, within the rename box's length.
import { expect, test } from "bun:test";
import { NAME_MAX, nameOf } from "../src/consoles.ts";

test("words with spaces", () => expect(nameOf("fedora upgrade")).toBe("fedora upgrade"));
test("punctuation", () => expect(nameOf("db: prod (ro)")).toBe("db: prod (ro)"));
test("trimmed", () => expect(nameOf("  logs  ")).toBe("logs"));
test("the longest the box takes", () => expect(nameOf("x".repeat(NAME_MAX))).toBe("x".repeat(NAME_MAX)));
test("empty refused", () => expect(() => nameOf("   ")).toThrow());
test("longer than the box refused", () => expect(() => nameOf("x".repeat(NAME_MAX + 1))).toThrow());
test("control characters refused", () => expect(() => nameOf("a\tb")).toThrow());
test("the list's field separator refused", () => expect(() => nameOf("a<|>b")).toThrow());
