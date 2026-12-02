# Registries: external things agents take turns holding

## Why

Agents on one machine share things only one may hold at a time: a production test machine
being patched, a branch being pushed, a PR being driven. Without a shared record two agents
patch the same machine, and nobody can say who opened which PR from which project.

## What

A **registry** is a reusable entity type, defined by my-claude (pr, repo, branch), in
settings.json (`registries: [...]`) or by a profile (`registries` on the profile):

- **global state:** claims under `projects/.claims`, one file per held thing, created
  exclusively (of two agents claiming at once exactly one wins), replaced whole on a handover;
  every claim, release and handover appended to `log.jsonl`, the record of who held what.
- **hooks:** `take` patterns on an agent's Bash commands claim before the command runs and
  refuse it (naming the holder and its folder) when another holds it; `give` patterns release
  after; `made` patterns record what a command created (a PR from `gh pr create`).
- **scripts:** `acquire`, `release`, `handover`: whatever does the real taking (a booking
  system, a lab's API). my-claude passes MC_ID, MC_HOLDER, MC_NOTE, MC_TO and reads the exit
  code; it knows nothing of the other side.
- **a prompt seed:** each registry's `brief`, with how to claim, release and hand over, in
  every agent's brief.
- **a window:** Ctrl+Shift+G lists what is held, newest first; Enter opens the registry's
  `open` URL for it (`{id}`, or named parts of `id`).

An agent that wants what another holds is told who and where, asks it over claude-peers, and
the holder hands it over (`my-claude handover <kind> <id> <project>/<repo>`).

## A key per registry

2026-12-02. Jason wanted the PRs on Meta+P and the archiver nodes on Meta+A. A registry's
definition carries `keys`, the window's shortcuts to its list alone: the built-in `pr` ships with
Meta+P, the brivo profile gives `node` Meta+A. Every registry is an item in the my-claude menu, so
the Settings shortcut table lists them and gui.keys rebinds them like any other action.

## Left out for now

MCP tools for the same operations (agents use the CLI); a registry's own `list` script (the
window shows what my-claude's agents hold).
