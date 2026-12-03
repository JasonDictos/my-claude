// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Consoles: plain shells on this machine, not tied to a project. One tmux session holds them,
// a window each, named console1, console2… (unique: a name is how the user tells them apart).
// They outlive tmux: a record of them and their scrollback is kept, and brought back after it dies.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename as move, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { loginShell, sh, shOk } from "./sh.ts";
import { ROOT, config } from "./store.ts";
import { SEP, VIEW_PREFIX, ensureServer, historyLimit, nativePanes } from "./tmux.ts";

// Not "mc-…": that is a project's session, and the terminal UI cycles through those.
export const SESSION = "my-claude-consoles";
export const TAB = "_consoles"; // what the window calls their group (no project name starts with "_")
export const NODE = `c:${TAB}`;
// each console's own entry under it, and back
export const nodeOf = (pane: string) => `${NODE}/${pane}`;
export const paneOf = (node: string) => node.startsWith(`${NODE}/`) ? node.slice(NODE.length + 1) : "";
export const NAME_MAX = 32; // the rename boxes stop there

// Anything a person types: tmux targets consoles by window id, never by name. Only what would
// garble the window list (a control character, list()'s separator) is refused.
export function nameOf(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > NAME_MAX || /[\x00-\x1f\x7f]/.test(name) || name.includes(SEP)) throw new Error(`'${name}' is no console name: 1 to ${NAME_MAX} characters, no control characters`);
  return name;
}

// cmd: what it was opened to run instead of a login shell (a peer's shell), "" for a plain one
export interface Console { name: string; pane: string; window: string; index: number; command: string; shell: boolean; dir: string; history: number; cmd: string }

export async function list(): Promise<Console[]> {
  const out = await sh("tmux", ["list-panes", "-s", "-t", `=${SESSION}`, "-F", ["#{window_name}", "#{pane_id}", "#{window_id}", "#{window_index}", "#{pane_current_command}", "#{pane_dead}", "#{pane_current_path}", "#{history_size}", "#{@mc_cmd}"].join(SEP)], { ok: true });
  const shell = (process.env.SHELL || "bash").split("/").pop();
  return out.split("\n").filter(Boolean).map((l) => l.split(SEP)).filter((f) => f[5] !== "1")
    .map(([name, pane, window, index, command, , dir, history, cmd]) => ({ name, pane, window, index: Number(index), command, shell: command === shell || /^-?(ba|z|fi|k|tc|c|da)?sh$/.test(command), dir, history: Number(history) || 0, cmd: cmd ?? "" }))
    .sort((a, b) => a.index - b.index);
}

// The first free "consoleN".
export const nextName = (have: string[]): string => { let n = 1; while (have.includes(`console${n}`)) n++; return `console${n}`; };
// `base` if no console has it, else "base 2", "base 3"…, within the length a name may have.
export const freeName = (base: string, have: string[]): string => {
  const b = base.slice(0, NAME_MAX);
  for (let n = 2, name = b; ; name = `${b.slice(0, NAME_MAX - String(n).length - 1)} ${n}`, n++) if (!have.includes(name)) return name;
};

// A new console in the home folder (a restored one: its own name and folder, its scrollback
// printed before its shell starts), running a login shell or `cmd`; its pane id. Those lost with
// a dead tmux come back first: the new one's record must not be the only one left.
export async function open(o: { name?: string; dir?: string; replay?: string; cmd?: string; restoring?: boolean } = {}): Promise<string> {
  if (!o.restoring) await restore();
  const have = await list();
  const name = o.name ?? nextName(have.map((c) => c.name));
  const login = loginShell(config().shell?.login !== false);
  const run = o.cmd ? ["sh", "-c", o.cmd] : [login.shell, ...login.args];
  const argv = o.replay ? ["sh", "-c", 'cat -- "$1"; shift; exec "$@"', "sh", o.replay, ...run] : run;
  const [shell, ...args] = argv;
  const where = ["-n", name, "-c", o.dir ?? homedir(), "-P", "-F", "#{pane_id}"];
  let pane: string;
  if (!await shOk("tmux", ["has-session", "-t", `=${SESSION}`])) {
    await ensureServer();
    // the first pane takes the global history limit as it is made: ours is lent for that
    const limit = historyLimit();
    const create = ["new-session", "-d", "-s", SESSION, "-x", "160", "-y", "48", ...where, shell, ...args];
    const before = limit ? await sh("tmux", ["start-server", ";", "show-options", "-gv", "history-limit"], { ok: true }) : "";
    try {
      pane = (await sh("tmux", limit ? ["set-option", "-g", "history-limit", String(limit), ";", ...create] : create)).trim();
    } finally {
      if (before) await sh("tmux", ["set-option", "-g", "history-limit", before], { ok: true });
    }
    if (limit) await sh("tmux", ["set-option", "-t", `=${SESSION}`, "history-limit", String(limit)], { ok: true });
    // closing the last console must not take tmux with it: then "closed" would read as "lost"
    await sh("tmux", ["set-option", "-g", "exit-empty", "off"], { ok: true });
  } else {
    pane = (await sh("tmux", ["new-window", "-d", "-t", `=${SESSION}:`, ...where, shell, ...args])).trim();
  }
  await dress(pane, o.cmd ?? "");
  return pane;
}

// The window names it; nothing the shell prints renames it. Natively the app sizes it.
async function dress(pane: string, cmd: string): Promise<void> {
  const set = (k: string, v: string) => ["set-option", "-w", "-t", pane, k, v];
  const opts: [string, string][] = [["automatic-rename", "off"], ["allow-rename", "off"], ["allow-set-title", "off"], ["aggressive-resize", "off"], ["window-size", nativePanes() ? "manual" : "smallest"],
    ...(cmd ? [["@mc_cmd", cmd]] as [string, string][] : [])];
  await sh("tmux", opts.flatMap(([k, v], i) => [...(i ? [";"] : []), ...set(k, v)]), { ok: true });
}

// A new name for a console: one no other console has.
export async function rename(pane: string, raw: string): Promise<string> {
  const name = nameOf(raw);
  const all = await list();
  const me = all.find((c) => c.pane === pane);
  if (!me) throw new Error("that console is gone");
  if (all.some((c) => c.pane !== pane && c.name === name)) throw new Error(`there is already a console called ${name}`);
  await sh("tmux", ["rename-window", "-t", me.window, name]);
  return name;
}

export async function close(pane: string): Promise<void> {
  await sh("tmux", ["kill-pane", "-t", pane], { ok: true });
  await keep(true); // closed on purpose: not to come back
}

// ---- outliving tmux
const STORE = () => join(ROOT, "consoles");
const INDEX = () => join(STORE(), "index.json");
export const KEEP_LINES = 10000; // scrollback kept per console
interface Saved { server: string; consoles: { name: string; dir: string; file: string; cmd?: string }[] }

// Which tmux server this is: its pid and start time ("" when none runs).
const serverId = async () => (await sh("tmux", ["display-message", "-p", "#{pid}:#{start_time}"], { ok: true })).trim();
const readSaved = async (): Promise<Saved> => {
  try { return JSON.parse(await readFile(INDEX(), "utf8")); } catch { return { server: "", consoles: [] }; }
};
// whole or not at all: a reboot mid-write must not leave half a record
async function writeWhole(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, text);
  await move(tmp, path);
}

const looks = new Map<string, string>(); // pane -> what it showed when its scrollback was last saved
let keptAt = 0;

// The consoles as they are now: name, order, folder, and the scrollback of each that changed
// (at most every 10 s unless forced). Closed ones drop out, so closed ones never come back.
export async function keep(force = false): Promise<void> {
  if (!force && Date.now() - keptAt < 10_000) return;
  keptAt = Date.now();
  const server = await serverId();
  if (!server) return; // tmux is gone: what was saved is what restore brings back
  const saved = await readSaved();
  const up = await shOk("tmux", ["has-session", "-t", `=${SESSION}`]);
  if (!up && saved.consoles.length && saved.server !== server) return; // lost with the last tmux: restore's to bring back
  await mkdir(STORE(), { recursive: true });
  const now: Saved = { server, consoles: [] };
  for (const c of up ? await list() : []) {
    const file = `${c.pane.replace(/\W/g, "")}.txt`;
    const screen = await sh("tmux", ["capture-pane", "-p", "-t", c.pane], { ok: true });
    const look = `${c.history}:${c.dir}:${createHash("sha1").update(screen).digest("hex")}`;
    if (force || looks.get(c.pane) !== look || !existsSync(join(STORE(), file))) {
      const text = await sh("tmux", ["capture-pane", "-p", "-e", "-J", "-S", `-${KEEP_LINES}`, "-t", c.pane], { ok: true });
      await writeWhole(join(STORE(), file), text.replace(/\n+$/, "\n"));
      looks.set(c.pane, look);
    }
    now.consoles.push({ name: c.name, dir: c.dir, file, ...(c.cmd ? { cmd: c.cmd } : {}) });
  }
  await writeWhole(INDEX(), JSON.stringify(now, null, 1) + "\n");
  const wanted = new Set(now.consoles.map((x) => x.file));
  for (const f of await readdir(STORE())) if (f.endsWith(".txt") && !wanted.has(f)) await rm(join(STORE(), f), { force: true });
}

// After tmux died (a reboot): the consoles back as they were, each in its folder, its scrollback
// above a new prompt. How many came back: none when they are up, or were closed.
export async function restore(): Promise<number> {
  if (await shOk("tmux", ["has-session", "-t", `=${SESSION}`])) return 0;
  const saved = await readSaved();
  if (!saved.consoles.length || (saved.server && saved.server === await serverId())) return 0;
  // the daemon and the window may both try: one does it
  const lock = join(STORE(), ".restoring");
  const held = await stat(lock).then((st) => Date.now() - st.mtimeMs < 60_000, () => false);
  if (held) return 0;
  await rm(lock, { recursive: true, force: true });
  try { await mkdir(lock); } catch { return 0; }
  try {
    for (const c of saved.consoles) {
      const replay = join(STORE(), c.file);
      await open({ name: c.name, dir: existsSync(c.dir) ? c.dir : homedir(), replay: existsSync(replay) ? replay : undefined, cmd: c.cmd, restoring: true });
    }
    await keep(true);
    return saved.consoles.length;
  } finally {
    await rmdir(lock).catch(() => {});
  }
}

// view mode (the fallback): a session of its own showing one console, gone with its client
export async function viewArgs(c: Console, sock: string): Promise<string[]> {
  const v = `${VIEW_PREFIX}${TAB}-${c.pane.replace(/^%/, "")}`;
  await sh("tmux", ["kill-session", "-t", `=${v}`], { ok: true });
  const set = (k: string, val: string) => ["set-option", k, val, ";"];
  return ["new-session", "-t", SESSION, "-s", v, ";", ...set("status", "off"), ...set("destroy-unattached", "on"), ...(sock ? set("@mc_host_sock", sock) : []),
    "select-window", "-t", `:${c.index}`, ";", "set-hook", "session-window-changed", "kill-session"];
}
