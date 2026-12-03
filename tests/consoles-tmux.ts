// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// consoles.test.ts's tmux half, run as a child with TMUX_TMPDIR given at spawn: everything here
// talks to a private server, and refuses to run (or kill one) otherwise.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as consoles from "../src/consoles.ts";

const tmp = process.env.TMUX_TMPDIR ?? "";
const sock = join(tmp, `tmux-${process.getuid!()}`, "default");
const fail = (m: string) => { console.log(m); process.exit(1); };
if (!tmp.includes("consoles-tmux-") || process.env.TMUX) fail("not a private tmux: refusing to run");
mkdirSync(dirname(sock), { recursive: true, mode: 0o700 }); // tmux makes it only for a socket it names itself
const tmux = (...a: string[]) => Bun.spawnSync(["tmux", "-S", sock, ...a]);
const server = () => Bun.spawnSync(["tmux", "display-message", "-p", "-t", "=other", "#{socket_path}"]).stdout.toString().trim();
const ran = join(tmp, "ran"), runs = () => { try { return readFileSync(ran, "utf8"); } catch { return ""; } };
const cmd = `echo x >> ${ran}; exec sleep 600`;
try {
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "other"); // up already: no systemd scope for it
  if (server() !== sock) fail(`the consoles would reach ${server()}, not ${sock}`);
  const pane = await consoles.open({ name: "r1", dir: tmp, cmd });
  const had = (await consoles.list()).find((c) => c.pane === pane)?.cmd;
  if (had !== cmd) fail(`listed with ${JSON.stringify(had)}`);
  await consoles.keep(true);
  tmux("kill-server");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "other");
  const n = await consoles.restore();
  if (n !== 1) fail(`restored ${n}`);
  const back = (await consoles.list()).find((c) => c.name === "r1")?.cmd;
  if (back !== cmd) fail(`back with ${JSON.stringify(back)}`);
  for (let i = 0; i < 50 && runs() !== "x\nx\n"; i++) await Bun.sleep(100);
  if (runs() !== "x\nx\n") fail(`ran ${JSON.stringify(runs())}`);
  // tmux died again, and a console is opened before anything brought the others back: they
  // come back first, never lost under the new one's record
  tmux("kill-server");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "other");
  await consoles.open({ name: "fresh" });
  await consoles.keep(true);
  const names = (await consoles.list()).map((c) => c.name).join();
  if (names !== "r1,fresh") fail(`after a new console on a new tmux: ${names}`);
  console.log("ok");
} finally {
  tmux("kill-server");
}
