# Ctrl+Tab goes back; a peer's shell as a console

2026-12-03.

## Ctrl+Tab: back where the keyboard was

Ctrl+Tab used to go to the next tab in the bar, and Ctrl+Shift+Tab to the next pane. To someone
who goes back and forth between two places, where that landed looked random: it followed the
bar's order, not theirs. The window already kept a browser's history of where the keyboard went
(the mouse's back and forward buttons walk it), so the keys now walk that history:

- Ctrl+Tab: Back. Pressed again, it goes further back.
- Ctrl+Shift+Tab: Forward.
- Next / previous project in the bar's order: Ctrl+PgDown / Ctrl+PgUp (as in browsers and Konsole).
- Next pane: Ctrl+Shift+O, which it already had.

## Shift: a peer's shell as a console

"Shell in its environment", and the host shell too, clicked with Shift held (its toolbar button,
its menu item, its entry in a list's menu), opens the shell as a console. A console floats over
whatever project is in front, instead of being a pane in the project. Pane › "…, as a console"
does the same from the menu, and can be given a key in Settings.

A key's own Shift (Ctrl+Shift+H) is not a Shift-click. The window tells them apart by the
shortcut event that reaches the action before it fires.

The console is named after the repo ("fetcher", "fetcher host"), numbered if that name is taken.
It runs `my-claude _shell`, so it lands in the peer's container when that is up, else on the
host. Its command is recorded with it (the tmux window option `@mc_cmd` and the saved record), so
after tmux dies it comes back running the same shell, not a plain login shell.

## Consoles come back whenever tmux does

Before, consoles were restored only when the daemon or the driver started. When tmux died under a
running daemon, the projects came back but the consoles did not. Worse, the first console opened
afterwards wrote a record holding only itself, so the others were lost for good.

Now the daemon restores them on every pass (as the driver does when there is no daemon), and
`consoles.open` restores the saved ones before making a new one.

This was found the hard way. A first version of the consoles test set `TMUX_TMPDIR` inside the
test process. Bun's child processes take the environment the process started with, not
`process.env` as changed later, so that test's `tmux kill-server` reached the user's own server,
twice. The tmux half of the test now runs in a child given its env at spawn
(tests/consoles-tmux.ts). It names its server's socket with `-S`, and refuses to run unless the
server the consoles module reaches is that private one.
