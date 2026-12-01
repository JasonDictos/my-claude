# Moving a repo between projects: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A repo moves from one project to another on the same machine, keeping its folder
and conversation: by drag and drop in the window, a menu item, or `my-claude move`.

**Architecture:** `core.movePeer` re-parents the peer's record between two `project.json`
files and restarts its session in the target. Deleting a project lists every path under
its folder, excludes the ones another project's repo is or lives in, and removes the rest.
The window turns a tree drop into a `drop` event; the driver confirms and calls core.

**Tech Stack:** bun/TypeScript (driver, CLI, core), Qt6 C++ (window), bash smoke test,
offscreen e2e (`tests/gui.sh`).

**Spec:** `design/2026-12-01-move-peer.md`

## Global Constraints

- Nothing moves on disk: the peer keeps `path` and `session`.
- A folder belongs to one project (`ownerOf`); a move never leaves it in two.
- Same machine only: a drop across machines is refused in the window.
- Every move made in the window asks first.
- The repo is public: nothing employer-specific in code, tests or docs.
- The GUI thread and the driver loop never wait on I/O.
- Comments brief, saying why.

## Review Focus

1. A move while the source is up and the target down: the pane closes, nothing starts, and
   `up` on the target later starts it on the same conversation (`--resume`).
2. Deleting the source after a move: the moved folder stays where it is; everything else of
   the source goes; undelete of the source puts the rest back beside it.
3. A name clash: `archiver` into a project that has one becomes `archiver-<from>`; a name
   given that also clashes is refused before anything changes.
4. Moving the lead: the source loses its lead, the target's lead is unchanged.
5. Closing a moved repo in its new project deletes its folder (a clone), where before the
   move the same close did.

---

### Task 1: `my-claude move` (core + CLI)

**Files:**
- Modify: `src/core.ts` (new `movePeer`, `moveName` next to `rmPeer`)
- Modify: `src/cli.ts` (case `move`, usage line)
- Test: `tests/smoke.sh`

**Interfaces:**
- Produces: `moveName(from: string, repo: string, to: string): string`: the name it gets in
  `to`: `repo`, or `${repo}-${from}` when `to` has a `repo`.
- Produces: `movePeer(from: string, repo: string, to: string, o?: { name?: string }): Promise<Peer>`.
  Dies (nothing changed) when `from === to`, the name is bad or taken in `to`, or `to`
  already has the path. Stops it in `from` (pane, occupant, shell panes), removes it there
  (lead cleared when it led), adds `{...peer, repo: name, role: "peer"}` to `to`, resyncs
  and tells both groups, refreshes both status lines, and `bring`s it when `to` is up.
- CLI: `my-claude move <from> <repo> <to> [--name N]` prints
  `moved <repo> from <from> to <to>` plus ` as <name>` when renamed.

- [ ] **Step 1: Failing smoke test** (after the clone/rm section, before the project delete):
  two projects `mva` (repos r1 linked, a clone of `origin.git`) and `mvb` (a peer named
  like the clone); `mc move mva origin mvb` → `mvb` lists `origin-mva` with the same path
  and session as before, `mva` no longer lists it, `mva`'s lead cleared when it was lead;
  `mc move mva r1 mva` fails; `mc move mva r1 mvb --name origin` fails and both records are
  unchanged; with `mvb` up, a moved peer gets a pane titled with its new name and the fake
  claude logs `--resume <same session>`.
- [ ] **Step 2: Run** `tests/smoke.sh |& tee <log>`. Expected: FAIL at the move (unknown command).
- [ ] **Step 3: Implement** `moveName`, `movePeer`, the CLI case.
- [ ] **Step 4: Run** `tests/smoke.sh |& tee <log>`. Expected: PASS.
- [ ] **Step 5: Commit** `my-claude move: a repo to another project, same folder and conversation`.

### Task 2: delete = every path minus the excludes; close and undelete agree

**Files:**
- Modify: `src/core.ts` (`projectPaths`, `deleteProject`, `projectLosses`, `rmPeer`'s slot)
- Modify: `src/store.ts` (`remove(name, keep)`, `restore` into a folder that still exists)
- Test: `tests/smoke.sh`

**Interfaces:**
- Consumes: `movePeer` (Task 1) in the test.
- Produces: `projectPaths(name: string): { remove: string[]; keep: string[] }`: the entries
  of `projects/<name>/`; an entry another project's peer path equals or lies inside is
  `keep`, the rest `remove`.
- `deleteProject` discards only clone folders in `remove` (losses checked on those only),
  then `remove(name, keep)` moves every other entry into the trash folder and leaves `keep`
  in place (the project folder stays when anything is kept).
- `restore` into an existing `projects/<name>/` (no `project.json` in it) moves the trash
  folder's entries in.
- `rmPeer`: a peer whose real path sits directly in a project folder under `projects/` is
  a clone there, deleted like one; a link stays a link.

- [ ] **Step 1: Failing smoke test**: after Task 1's move, `mc delete mva` keeps
  `projects/mva/origin` (now `mvb`'s) with its files and `.git`, trashes `mva`'s record;
  `mc undelete mva` restores it beside the kept folder; `mc rm mvb origin-mva` then deletes
  that folder.
- [ ] **Step 2: Run** `tests/smoke.sh |& tee <log>`. Expected: FAIL (the moved folder deleted).
- [ ] **Step 3: Implement** the four changes.
- [ ] **Step 4: Run** `tests/smoke.sh |& tee <log>`. Expected: PASS.
- [ ] **Step 5: Commit** `Deleting a project keeps folders another project owns`.

### Task 3: the window: drag and drop, Move to project…, the dialog

**Files:**
- Modify: `host/src/host.cpp`, `host/src/host.h` (tree drag/drop, `treeDrop`, test op `drop`,
  `onto` untagged in `routeEvent`)
- Modify: `host/PROTOCOL.md` (`drag`/`drop` node fields, the `drop` event)
- Modify: `src/gui.ts` (node fields, `drop` event, `peer.move` action, `moveDialog`)
- Test: `tests/gui-e2e.ts`

**Interfaces:**
- Consumes: `moveName`, `movePeer` (Task 1).
- Node fields: `drag: true` on repo and project nodes, `drop: true` on project nodes.
- Event: `{ev: "drop", node, onto}`, emitted only when `onto` has `drop`, both are on one
  machine, `onto` is not `node` and not `node`'s parent project. Test op
  `{op: "drop", node, onto}` takes the same path as a mouse drop.
- Driver: `moveDialog(from: string, repos: string[], to: string)`: one `ask` titled
  `Move <repo> to <to>?` (or `Merge <from> into <to>?`), text saying the session relaunches
  there on the same conversation and naming any repo mid-turn (pane up and `attn` not
  `wait`), a name field per repo prefilled with `moveName`, ok `Move`; on ok, `movePeer`
  per repo in `this.work`. Action `peer.move` "Move to project…" (key `v`): the same
  dialog with a `to` choice of the other projects first.

- [ ] **Step 1: Failing e2e**: in the demo setup, `drop` `r:demo/<repo>` onto a second
  project → a dialog; `answer(null)` → nothing moved; again with `answer({})` → the record
  and the tree show it under the second project; `drop` onto its own project → no dialog;
  `peer.move` with `{to: "demo"}` moves it back; dropping a project onto another moves all
  its repos.
- [ ] **Step 2: Run** `tests/gui.sh |& tee <log>`. Expected: FAIL (no dialog after the drop).
- [ ] **Step 3: Implement** host and driver parts.
- [ ] **Step 4: Run** `tests/gui.sh |& tee <log>`, then `tests/smoke.sh` and
  `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `Drag a repo onto another project to move it there`; update
  `design/README.md`'s story.
