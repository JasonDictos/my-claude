// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// What the agents created on GitHub (PRs, repos), kept on their repo's record: read from the
// command that made it and what it printed, as it happens (a hook) or from a conversation (a scan).
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { type Made, listProjects, load, peerOf, save, transcriptPath } from "./store.ts";

const PR = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const REPO = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?![\w./-])/g;
const TITLE = /(?:^|\s)(?:--title|-t)(?:\s+|=)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/;

// The PR or repo a command created: only a create, and only what it printed (a create that
// failed printed no new URL).
export function madeBy(command: string, output: string): Omit<Made, "session" | "when">[] {
  if (/\bgh\s+pr\s+create\b/.test(command)) {
    const url = output.match(PR)?.pop();
    if (!url) return [];
    const t = TITLE.exec(command);
    const title = t ? (t[1] ?? t[2] ?? t[3])?.replace(/\\(.)/g, "$1") : undefined;
    return [{ kind: "pr", url, ...(title ? { title } : {}) }];
  }
  if (/\bgh\s+repo\s+create\b/.test(command)) {
    const url = output.match(REPO)?.pop();
    return url ? [{ kind: "repo", url }] : [];
  }
  return [];
}

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x === "string" ? x : x?.text ?? "")).join("\n") : "";

// What a conversation's commands created: each Bash call paired with its result.
export function scanTranscript(file: string): Made[] {
  const session = basename(file, ".jsonl");
  const asked = new Map<string, string>();
  const out: Made[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    for (const c of Array.isArray(e?.message?.content) ? e.message.content : []) {
      if (c?.type === "tool_use" && c.name === "Bash" && typeof c.input?.command === "string") asked.set(c.id, c.input.command);
      else if (c?.type === "tool_result" && asked.has(c.tool_use_id)) {
        for (const m of madeBy(asked.get(c.tool_use_id)!, textOf(c.content))) out.push({ ...m, session, when: Date.parse(e.timestamp) || Date.now() });
      }
    }
  }
  return out;
}

// Onto the repo's record, each URL once; how many were new.
export function record(name: string, repo: string, made: Made[]): number {
  if (!made.length) return 0;
  const p = load(name);
  const peer = peerOf(p, repo);
  const have = new Map((peer.made ?? []).map((m) => [m.url, m]));
  let added = 0;
  for (const m of made) {
    const was = have.get(m.url);
    if (!was) { have.set(m.url, m); added++; } else if (!was.title && m.title) was.title = m.title;
  }
  peer.made = [...have.values()].sort((a, b) => a.when - b.when);
  save(p);
  return added;
}

// The hook after an agent's Bash call (its JSON on stdin): what it created, recorded.
export function fromHook(name: string, repo: string, input: string): number {
  let h: any;
  try { h = JSON.parse(input); } catch { return 0; }
  const out = [h?.tool_response?.stdout, h?.tool_response?.stderr, textOf(h?.tool_response?.content)].filter(Boolean).join("\n");
  const session = String(h?.session_id ?? peerOf(load(name), repo).session);
  return record(name, repo, madeBy(String(h?.tool_input?.command ?? ""), out).map((m) => ({ ...m, session, when: Date.now() })));
}

// Every repo's conversation read for what it created before the hook was there.
export function scanAll(): number {
  let added = 0;
  for (const p of listProjects()) for (const peer of p.peers) {
    const f = transcriptPath(peer.path, peer.session);
    if (existsSync(f)) added += record(p.name, peer.repo, scanTranscript(f));
  }
  return added;
}

// Everything made, newest first, with where it came from.
export const allMade = (): (Made & { project: string; repo: string })[] =>
  listProjects().flatMap((p) => p.peers.flatMap((x) => (x.made ?? []).map((m) => ({ ...m, project: p.name, repo: x.repo })))).sort((a, b) => b.when - a.when);
