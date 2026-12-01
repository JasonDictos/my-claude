// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Claims: what one agent at a time may hold (a PR, a branch, a test machine…), shared by every
// my-claude session on this machine. A claim is a file created exclusively, so of two agents
// claiming at once exactly one wins; a handover replaces it whole. Each claim, release and
// handover is also a line appended to a log (one short write, no lock): who did what, when.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECTS, die } from "./store.ts";

export interface Holder { project: string; repo: string; path?: string }
export interface Claim extends Holder { kind: string; id: string; when: number; title?: string; note?: string }
export interface Event extends Claim { op: "claim" | "release" | "handover" }

const DIR = () => join(PROJECTS, ".claims");
const LOG = () => join(DIR(), "log.jsonl");
const fileOf = (kind: string, id: string) => join(DIR(), `${kind}--${encodeURIComponent(id)}.json`);
export const who = (h: Holder) => `${h.project}/${h.repo}`;
const same = (a: Holder, b: Holder) => a.project === b.project && a.repo === b.repo;
const read = (f: string): Claim | null => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const note = (op: Event["op"], c: Claim) => appendFileSync(LOG(), JSON.stringify({ op, ...c }) + "\n");

// Taken (fresh: just now), or refused with who holds it. The holder claiming again is fine.
export function claim(c: Omit<Claim, "when"> & { when?: number }): { ok: boolean; held: Claim; fresh: boolean } {
  mkdirSync(DIR(), { recursive: true });
  const mine: Claim = { ...c, when: c.when ?? Date.now() };
  const f = fileOf(c.kind, c.id);
  try {
    writeFileSync(f, JSON.stringify(mine), { flag: "wx" });
  } catch (e: any) {
    if (e?.code !== "EEXIST") throw e;
    const held = read(f);
    if (!held) return claim(c); // released between the two looks
    return { ok: same(held, c), held, fresh: false };
  }
  note("claim", mine);
  return { ok: true, held: mine, fresh: true };
}

// Freed by its holder (null: by the user, whoever holds it). The claim it was, or null if none.
export function release(kind: string, id: string, by: Holder | null): Claim | null {
  const f = fileOf(kind, id);
  const held = read(f);
  if (!held) return null;
  if (by && !same(held, by)) die(`${kind} ${id} is held by ${who(held)}, not ${who(by)}`);
  unlinkSync(f);
  note("release", { ...held, when: Date.now() });
  return held;
}

// From its holder to another in one step: the file is replaced whole, never absent.
export function handover(kind: string, id: string, from: Holder, to: Holder): Claim {
  const f = fileOf(kind, id);
  const held = read(f);
  if (!held) die(`nobody holds ${kind} ${id}`);
  if (!same(held, from)) die(`${kind} ${id} is held by ${who(held)}, not ${who(from)}`);
  const next: Claim = { ...held, project: to.project, repo: to.repo, path: to.path, when: Date.now() };
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next));
  renameSync(tmp, f);
  note("handover", next);
  return next;
}

// What is held now (of one kind), newest first.
export function claims(kind?: string): Claim[] {
  if (!existsSync(DIR())) return [];
  return readdirSync(DIR()).filter((f) => f.endsWith(".json") && (!kind || f.startsWith(`${kind}--`)))
    .map((f) => read(join(DIR(), f))).filter((c): c is Claim => !!c).sort((a, b) => b.when - a.when);
}

export function history(): Event[] {
  if (!existsSync(LOG())) return [];
  return readFileSync(LOG(), "utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

// What an agent is told when it wants what another holds: who, where, and how to ask.
export function refusal(c: Claim): string {
  return `${c.kind} ${c.id} is held by ${who(c)}${c.path ? ` (${c.path})` : ""} since ${new Date(c.when).toLocaleString()}${c.note ? `: ${c.note}` : ""}. ` +
    `Ask that session over claude-peers${c.path ? ` (send_message to "${c.path}")` : ""} to hand it over to you; it runs: my-claude handover ${c.kind} ${c.id} <your project>/<your repo>.`;
}
