// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Before any test loads my-claude: a root of its own. bun runs every test file in one process,
// and the first to load the store fixes where it writes; it must never be the user's.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MY_CLAUDE_ROOT = mkdtempSync(join(tmpdir(), "my-claude-test-"));
