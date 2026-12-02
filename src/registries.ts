// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// Registries: the kinds of external things agents take turns holding. my-claude's own (pr, repo,
// branch), settings.json's "registries" and each profile's; the hooks tying them to an agent's
// commands, and the scripts that do the real taking (whatever they do: my-claude never looks).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import * as claims from "./claims.ts";
import { profiles } from "./profiles/index.ts";
import type { RegistryDef } from "./profiles/types.ts";
import { shq } from "./sh.ts";
import { config, die, listProjects, save, transcriptPath } from "./store.ts";

const TITLE = `(?:^|\\s)(?:--title|-t)(?:\\s+|=)(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)'|(\\S+))`;
export const BUILTIN: RegistryDef[] = [
  { kind: "pr", title: "Pull requests", keys: ["Meta+P"], open: "{id}", brief: "A PR you open with gh pr create is recorded as yours in the pr registry.",
    made: [{ command: "\\bgh\\s+pr\\s+create\\b", output: "https://github\\.com/[\\w.-]+/[\\w.-]+/pull/\\d+", title: TITLE }] },
  { kind: "repo", title: "Repositories", open: "{id}",
    made: [{ command: "\\bgh\\s+repo\\s+create\\b", output: "https://github\\.com/[\\w.-]+/[\\w.-]+(?![\\w./-])" }] },
  { kind: "branch", title: "Branches", id: "^(?<repo>[\\w.-]+/[\\w.-]+):(?<branch>.+)$", open: "https://github.com/{repo}/tree/{branch}",
    brief: "Before pushing to a branch another session might push to as well, claim it: branch <org/repo>:<branch>." },
];

// The kinds known here: built-in, settings.json's, the profile's (one profile, or all of them);
// a later one of a kind replaces an earlier one.
export function registries(profile?: string): RegistryDef[] {
  const from = profile ? [profiles[profile]] : Object.values(profiles);
  const byKind = new Map<string, RegistryDef>();
  for (const r of [...BUILTIN, ...((config().registries ?? []) as RegistryDef[]), ...from.flatMap((p) => p?.registries ?? [])]) byKind.set(r.kind, r);
  return [...byKind.values()];
}
export const registry = (kind: string, profile?: string): RegistryDef =>
  registries(profile).find((r) => r.kind === kind) ?? die(`no registry '${kind}' (have: ${registries(profile).map((r) => r.kind).join(", ")})`);

// The id a match names (its last group) and, with two or more, its title (the first).
function named(m: RegExpMatchArray): { id: string; title?: string } {
  const g = m.slice(1).filter((x) => x !== undefined);
  return { id: g.length ? g[g.length - 1] : m[0], ...(g.length > 1 ? { title: g[0] } : {}) };
}
const holderOf = (h: claims.Holder) => `my-claude ${claims.who(h)}`;

function script(cmd: string | undefined, env: Record<string, string>): { ok: boolean; said: string } {
  if (!cmd) return { ok: true, said: "" };
  const r = spawnSync("sh", ["-c", cmd], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 });
  return { ok: r.status === 0, said: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

// Taken for `h`: first among my-claude's sessions (atomic), then by the registry's script. Refused:
// what to tell the agent.
export function acquire(r: RegistryDef, id: string, h: claims.Holder, o: { title?: string; note?: string } = {}): { ok: true } | { ok: false; why: string } {
  const got = claims.claim({ kind: r.kind, id, ...h, ...o });
  if (!got.ok) return { ok: false, why: claims.refusal(got.held) };
  if (!got.fresh) return { ok: true }; // held already: its script ran when it was taken
  const s = script(r.acquire, { MC_ID: id, MC_HOLDER: holderOf(h), MC_NOTE: o.note ?? o.title ?? "" });
  if (s.ok) return { ok: true };
  claims.release(r.kind, id, h);
  return { ok: false, why: `${r.kind} ${id} could not be taken: ${s.said || "its acquire script failed"}` };
}

export function give(r: RegistryDef, id: string, by: claims.Holder | null): claims.Claim | null {
  const held = claims.claims(r.kind).find((c) => c.id === id);
  if (!held) return null;
  if (by && (held.project !== by.project || held.repo !== by.repo)) die(`${r.kind} ${id} is held by ${claims.who(held)}, not ${claims.who(by)}`);
  const s = script(r.release, { MC_ID: id, MC_HOLDER: holderOf(held) });
  if (!s.ok) die(`${r.kind} ${id} was not released: ${s.said || "its release script failed"}`);
  return claims.release(r.kind, id, by);
}

export function handover(r: RegistryDef, id: string, from: claims.Holder, to: claims.Holder): claims.Claim {
  const held = claims.claims(r.kind).find((c) => c.id === id);
  if (held && (held.project !== from.project || held.repo !== from.repo)) die(`${r.kind} ${id} is held by ${claims.who(held)}, not ${claims.who(from)}`);
  const s = script(r.handover, { MC_ID: id, MC_HOLDER: holderOf(from), MC_TO: holderOf(to) });
  if (!s.ok) die(`${r.kind} ${id} was not handed over: ${s.said || "its handover script failed"}`);
  return claims.handover(r.kind, id, from, to);
}

// What an agent's command does to the registries. Before it runs ("pre"): what it takes, the
// command refused when another holds it. After ("post"): what it gave back or made. `replay`
// (from a conversation, at `when`): recorded only, no script run, nothing refused.
export function onCommand(phase: "pre" | "post", regs: RegistryDef[], h: claims.Holder, command: string, output = "", replay?: { when: number }): { refused?: string } {
  for (const r of regs) {
    if (phase === "pre") {
      for (const re of r.take ?? []) for (const m of command.matchAll(new RegExp(re, "g"))) {
        const { id, title } = named(m);
        if (replay) { claims.claim({ kind: r.kind, id, ...h, ...(title ? { title } : {}), when: replay.when }); continue; }
        const got = acquire(r, id, h, { title, note: command.slice(0, 200) });
        if (!got.ok) return { refused: got.why };
      }
      continue;
    }
    for (const re of r.give ?? []) for (const m of command.matchAll(new RegExp(re, "g"))) {
      try { replay ? claims.release(r.kind, named(m).id, h) : give(r, named(m).id, h); } catch { /* not this agent's: left with its holder */ }
    }
    for (const mk of r.made ?? []) {
      if (!new RegExp(mk.command).test(command)) continue;
      const hit = [...output.matchAll(new RegExp(mk.output, "g"))].pop();
      if (!hit) continue; // a create that failed printed no new one
      const t = mk.title ? new RegExp(mk.title).exec(command) : null;
      const title = t ? t.slice(1).find((x) => x !== undefined)?.replace(/\\(.)/g, "$1") : undefined;
      claims.claim({ kind: r.kind, id: hit[0], ...h, ...(title ? { title } : {}), ...(replay ? { when: replay.when } : {}) });
    }
  }
  return {};
}

// The longest plain run of a pattern: a shell test on it spares every other command a start.
export function literalOf(re: string): string {
  const runs = re.replace(/\\[dDsSwWbB]|\(\?[:!=<]?|[()[\]{}*+?|^$]/g, "\u0000").replace(/\\(.)/g, "$1").split("\u0000");
  return runs.reduce((a, b) => (b.length > a.length ? b : a), "").replace(/['"]/g, "");
}

// The shell line a hook runs: only when a registry's pattern could be in it does my-claude start.
export function hookLine(phase: "pre" | "post", regs: RegistryDef[], cli: string, project: string, repo: string): string | null {
  const pats = regs.flatMap((r) => (phase === "pre" ? r.take ?? [] : [...(r.give ?? []), ...(r.made ?? []).map((m) => m.command)]));
  const lits = [...new Set(pats.map(literalOf).filter((l) => l.length >= 3))];
  if (!lits.length) return null;
  // the hook's rules travel with it: an agent in a container may not see this machine's settings
  const rules = Buffer.from(JSON.stringify(regs.map(({ kind, take, give, made, acquire, release, handover }) => ({ kind, take, give, made, acquire, release, handover })))).toString("base64");
  return `j=$(cat); case "$j" in ${lits.map((l) => `*'${l}'*`).join("|")}) printf '%s' "$j" | ${shq(cli)} _registry ${phase} ${shq(project)} ${shq(repo)} ${rules};; esac`;
}

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x === "string" ? x : x?.text ?? "")).join("\n") : "";

// A conversation's Bash calls, in order, with what each printed: to replay through the registries
// what an agent did before the hooks were there.
export function bashCalls(file: string): { command: string; output: string; when: number; session: string }[] {
  const session = basename(file, ".jsonl");
  const asked = new Map<string, string>();
  const out: { command: string; output: string; when: number; session: string }[] = [];
  let when = 0; // an entry without a time is as late as the one before it
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    when = Date.parse(e?.timestamp) || when;
    for (const c of Array.isArray(e?.message?.content) ? e.message.content : []) {
      if (c?.type === "tool_use" && c.name === "Bash" && typeof c.input?.command === "string") asked.set(c.id, c.input.command);
      else if (c?.type === "tool_result" && asked.has(c.tool_use_id)) out.push({ command: asked.get(c.tool_use_id)!, output: textOf(c.content), when, session });
    }
  }
  return out;
}

// What the agents did before the hooks were there, replayed in time order from their
// conversations: made, taken, given back. What a repo's record still lists as made (an earlier
// my-claude kept it there) moves in too. How many claims are new.
export function scanAll(): number {
  const before = claims.claims().length;
  const calls: { h: claims.Holder; profile: string; command: string; output: string; when: number }[] = [];
  for (const p of listProjects()) for (const peer of p.peers) {
    const h = { project: p.name, repo: peer.repo, path: peer.path };
    const old = (peer as { made?: { kind: string; url: string; title?: string; when: number }[] }).made;
    if (old) {
      for (const m of old) claims.claim({ kind: m.kind, id: m.url, ...h, ...(m.title ? { title: m.title } : {}), when: m.when });
      delete (peer as { made?: unknown }).made;
      save(p);
    }
    const f = transcriptPath(peer.path, peer.session);
    if (existsSync(f)) for (const c of bashCalls(f)) calls.push({ h, profile: p.profile, ...c });
  }
  for (const c of calls.sort((a, b) => a.when - b.when)) {
    const regs = registries(c.profile);
    onCommand("pre", regs, c.h, c.command, "", { when: c.when });
    onCommand("post", regs, c.h, c.command, c.output, { when: c.when });
  }
  return claims.claims().length - before;
}

// What the window opens for one: its registry's URL, with the id (or the id's named parts) in it.
export function openUrl(kind: string, id: string): string | null {
  const r = registries().find((x) => x.kind === kind);
  if (!r?.open) return null;
  const parts = (r.id ? new RegExp(r.id).exec(id)?.groups : undefined) ?? {};
  const url = r.open.replace(/\{(\w+)\}/g, (_, k: string) => (k === "id" ? id : parts[k] ?? ""));
  return /^[a-z][\w+.-]*:\/\//i.test(url) ? url : null;
}
