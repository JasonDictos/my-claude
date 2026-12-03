// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Jason Dictos - my-claude, https://github.com/JasonDictos/my-claude
// The user in tests/gui.sh: raises what clicks and keys raise (`emit`), answers dialogs, and
// checks what the window shows and what tmux and the records say.
import { connect } from "node:net";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const tmp = process.env.E2E_TMP!, bin = process.env.E2E_BIN!, driver = process.env.E2E_DRIVER!;
const root = process.env.MY_CLAUDE_ROOT!;
const sock = join(tmp, "host.sock");
const sh = (cmd: string, args: string[]) => Bun.spawnSync([cmd, ...args], { stdout: "pipe", stderr: "pipe" }).stdout.toString().trim();
const tmux = (...args: string[]) => sh("tmux", args);
const record = (name: string) => JSON.parse(readFileSync(join(root, "projects", name, "project.json"), "utf8"));
let host: ReturnType<typeof Bun.spawn> | null = null;
const fail = (m: string, extra?: unknown): never => {
  console.error("FAIL:", m, extra === undefined ? "" : "\n" + JSON.stringify(extra, null, 1));
  console.error("tmux sessions:", tmux("list-sessions", "-F", "#{session_name} attached=#{session_attached} group=#{session_group}"));
  if (host) {
    console.error(`window: pid ${host.pid} exitCode=${host.exitCode} signal=${host.signalCode}`);
    // A window that stopped answering: where is it stuck?
    if (host.exitCode === null && process.env.E2E_STACK) console.error(sh("gdb", ["-p", String(host.pid), "-batch", "-ex", "bt 25"]).split("\n").filter((x) => x.startsWith("#")).join("\n"));
  }
  host?.kill();
  process.exit(1);
};
setTimeout(() => fail("timeout"), 170_000);

function startHost(env: Record<string, string | undefined> = process.env) {
  host = Bun.spawn([bin, "--socket", sock, "--driver", driver], { stdout: "ignore", stderr: "inherit", env });
  Bun.write(join(tmp, `host.pid.${host.pid}`), String(host.pid));
  return host;
}
async function client() {
  for (let i = 0; i < 100 && !existsSync(sock); i++) await Bun.sleep(50);
  let c!: ReturnType<typeof connect>;
  for (let i = 0; ; i++) {
    try { c = connect(sock); await new Promise((r, j) => { c.on("connect", r); c.on("error", j); }); break; } catch (e) { if (i > 60) throw e; await Bun.sleep(100); }
  }
  const got: any[] = [];
  let buf = "";
  c.on("data", (d) => { buf += d; for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) { got.push(JSON.parse(buf.slice(0, nl))); buf = buf.slice(nl + 1); } });
  const send = (o: object) => c.write(JSON.stringify(o) + "\n");
  const until = async (ev: string, pred: (m: any) => boolean = () => true, what = ev, tries = 500) => {
    for (let i = 0; i < tries; i++) {
      const k = got.findIndex((x) => x.ev === ev && pred(x));
      if (k >= 0) return got.splice(k, 1)[0];
      await Bun.sleep(20);
    }
    return fail(`no ${what}`, got.slice(-6));
  };
  const list = async () => { send({ op: "list" }); return until("list"); };
  // Poll the window until it looks a certain way.
  const shows = async (what: string, pred: (l: any) => boolean, ms = 15000) => {
    let l: any;
    for (const t0 = Date.now(); Date.now() - t0 < ms; ) { l = await list(); if (pred(l)) return l; await Bun.sleep(150); }
    return fail(`window never showed: ${what}`, { terminals: l.terminals, tabs: l.tabs, asks: l.asks, nodes: l.nodes });
  };
  const act = (action: string, o: object = {}) => send({ op: "emit", event: { ev: "action", action, ...o } });
  // Answer the dialog an action opens.
  const answer = async (values: object | null) => {
    const l = await shows("a dialog", (x) => x.asks.length > 0);
    send(values === null ? { op: "answer", id: l.asks[0], cancelled: true } : { op: "answer", id: l.asks[0], values });
    await shows("the dialog to close", (x) => !x.asks.includes(l.asks[0]));
  };
  return { c, got, send, until, list, shows, act, answer };
}
// the projects' panes (the consoles, in their panel, are not a project's)
const titles = (l: any, tab?: string) => l.terminals.filter((t: any) => t.tab !== "_consoles" && (!tab || t.tab === tab)).map((t: any) => t.title).join(",");
// How the window shows a pane: as its terminal through a tmux control client (native), or
// as a tmux client of its own drawing it (a "view" session per pane).
const native = process.env.E2E_PANES !== "view";
const views = () => tmux("list-sessions", "-F", "#{session_name} #{session_attached}").split("\n").filter((s) => s.startsWith("mcv-"));
const controls = () => tmux("list-clients", "-F", "#{client_control_mode} #{session_name} #{client_name}").split("\n").filter((s) => s.startsWith("1 "));
// What the window holds on to in tmux, either way.
const attached = () => (native ? controls() : views());

// --- the window opens on the running project: a tab, a pane per peer, the solo layout underneath
startHost();
let u = await client();
await u.until("hello");
let l = await u.shows("demo with r1 and r2", (x) => titles(x) === "r1,r2" && x.tabs.join() === "demo");
if (!l.nodes.some((n: any) => n.id === "p:demo") || !l.nodes.some((n: any) => n.id === "r:demo/r2")) fail("sidebar entries", l.nodes);
if (!["app.new", "pane.shell", "host.tab-next", "host.pane-next", "pane.close"].every((a) => l.actions.includes(a))) fail("menu actions", l.actions);
if (record("demo").layout !== "solo") fail("project should be recorded solo");
if (tmux("list-windows", "-t", "=mc-demo", "-F", "#{window_panes}").split("\n").join() !== "1,1") fail("solo: one pane per window");
if (tmux("list-panes", "-s", "-t", "=mc-demo", "-F", "#{pane_title}").includes("my-claude-panel")) fail("solo keeps no panel");
if (native) {
  l = await u.shows("both panes live", (x) => x.terminals.length === 2 && x.terminals.every((t: any) => t.native && t.live));
  if (controls().length !== 1 || !controls()[0].startsWith("1 mc-demo ") || views().length) fail("one control client on the project's session, no view sessions", { controls: controls(), views: views() });
  // each tmux window has the size of the terminal that shows it
  for (const t of l.terminals) {
    const pane = t.id.split("/")[1];
    for (let i = 0; i < 40 && tmux("display-message", "-p", "-t", pane, "#{pane_width}x#{pane_height}") !== `${t.cols}x${t.rows}`; i++) await Bun.sleep(50);
    const size = tmux("display-message", "-p", "-t", pane, "#{pane_width}x#{pane_height}");
    if (size !== `${t.cols}x${t.rows}`) fail("a pane should have its terminal's size", { pane, tmux: size, terminal: `${t.cols}x${t.rows}` });
  }
  if (tmux("display-message", "-p", "-t", l.terminals[0].id.split("/")[1], "#{history_limit}") !== "50000") fail("panes should carry the bounded tmux history");
  // rows past a pane's scrollback and screen (a stale scrollbar under the mouse asks for those)
  // read as nothing: the terminal library would read past its lines and take the window down
  {
    const id = l.terminals[0].id;
    u.send({ op: "screen", id, from: 0, to: 0 });
    const s = await u.until("screen", (m) => m.id === id);
    u.send({ op: "screen", id, from: s.history + s.rows, to: s.history + s.rows + 200 });
    const past = await u.until("screen", (m) => m.id === id);
    if (past.text.trim() !== "") fail("rows past the end should read as nothing", past.text);
    u.send({ op: "screen", id, from: -50, to: -1 });
    if ((await u.until("screen", (m) => m.id === id)).text.trim() !== "") fail("rows before the scrollback should read as nothing");
  }
} else {
  for (let i = 0; i < 40 && views().length < 2; i++) await Bun.sleep(100);
  if (views().length !== 2 || !views().every((v) => v.endsWith(" 1"))) fail("one attached view per pane", views());
}
const r1 = l.terminals.find((t: any) => t.title === "r1");
if (r1.node !== "r:demo/r1") fail("pane should point at its sidebar entry", r1);
// a finished turn's mark goes once its terminal is looked at; a question stays until answered
{
  const mark = join(root, "projects", "demo", ".attn", "r1");
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, "wait");
  u.send({ op: "emit", event: { ev: "seen", id: r1.id } });
  for (let i = 0; i < 100 && existsSync(mark); i++) await Bun.sleep(50);
  if (existsSync(mark)) fail("a finished turn should be read once its terminal is seen");
  writeFileSync(mark, "ask");
  u.send({ op: "emit", event: { ev: "seen", id: r1.id } });
  await Bun.sleep(1000);
  if (!existsSync(mark)) fail("a question should stay until it is answered");
  rmSync(mark);
}
// an agent's state on its entry: frames while it works, stills when it asks (bold) or is done.
// r2: the keyboard stays in r1, so r2's finished turn is not read the moment it shows.
{
  u.send({ op: "focus", id: r1.id });
  await u.shows("r1 with the keyboard", (x) => x.terminals.find((t: any) => t.id === r1.id)?.active === true);
  const mark = join(root, "projects", "demo", ".attn", "r2");
  const node = (x: any) => x.nodes.find((n: any) => n.id === "r:demo/r2");
  writeFileSync(mark, "work");
  await u.shows("r2 working", (x) => node(x)?.state === "work");
  const icons = new Set<string>();
  for (const t0 = Date.now(); Date.now() - t0 < 1500; await Bun.sleep(40)) icons.add(node(await u.list())?.icon);
  if (icons.size < 3 || ![...icons].every((i) => /^console-working-\d\d$/.test(i))) fail("a working agent's icon should step through its frames", [...icons]);
  writeFileSync(mark, "ask");
  await u.shows("r2 asking: its still, in bold", (x) => node(x)?.state === "ask" && node(x)?.icon === "console-asking" && node(x)?.bold === true);
  writeFileSync(mark, "wait");
  await u.shows("r2 done", (x) => node(x)?.state === "wait" && node(x)?.icon === "console-done" && node(x)?.bold === false);
  rmSync(mark);
  await u.shows("r2 idle", (x) => node(x)?.state === "" && node(x)?.icon === "console");
  // an agent launched before the hooks knew "work": its screen's last line says it is busy
  const r2 = (await u.list()).terminals.find((t: any) => t.title === "r2");
  u.send({ op: "send", id: r2.id, text: "  bypass permissions on · esc to interrupt" });
  await u.shows("r2 busy by its footer", (x) => node(x)?.state === "work");
  u.send({ op: "send", id: r2.id, text: "\rx\rx\rx\r" });
  await u.shows("r2 idle once the footer is gone", (x) => node(x)?.state === "");
}
// Open folder: the repo's, or the project's, in the desktop's file manager (tests only note it)
{
  const press = async (keys: string) => { u.send({ op: "key", keys }); return u.until("keyed", (m: any) => m.keys === keys); };
  const r1path = record("demo").peers.find((x: any) => x.repo === "r1").path;
  u.act("peer.files", { node: "r:demo/r1" });
  await u.shows("r1's folder opened", (x) => x.opened === `file://${r1path}`);
  u.act("project.files", { node: "p:demo" });
  await u.shows("the project's folder opened", (x) => x.opened === `file://${join(root, "projects", "demo")}`);
  // Copy path: the same folders, onto the clipboard (to cd there from a console)
  u.act("peer.copypath", { node: "r:demo/r1" });
  await u.shows("r1's path copied", (x) => x.clipboard === r1path);
  u.act("project.copypath", { node: "p:demo" });
  await u.shows("the project's path copied", (x) => x.clipboard === join(root, "projects", "demo"));
  // in the list its key is Ctrl+F; a bare f is the list's type-to-find
  u.send({ op: "focus", id: r1.id });
  await u.shows("r1 with the keyboard", (x) => x.terminals.find((t: any) => t.id === r1.id)?.active === true);
  if ((await press("Ctrl+`")).focus !== "QTreeWidget") fail("Ctrl+` should put the keyboard in the project list");
  u.send({ op: "sidebar", select: "r:demo/r1" });
  await u.shows("the list on r1", (x) => x.selected === "r:demo/r1");
  await press("f");
  await Bun.sleep(300);
  if ((await u.list()).opened !== `file://${join(root, "projects", "demo")}`) fail("a bare f should not run Open folder");
  await press("Ctrl+F");
  await u.shows("Ctrl+F in the list opens r1's folder", (x) => x.opened === `file://${r1path}`);
  await press("Ctrl+`");
  // a link clicked in a terminal opens; an "email address" never does (boost-thread@1.90.0 is one)
  u.send({ op: "link", url: "https://example.com/x" });
  u.send({ op: "link", url: "mailto:boost-thread@1.90.0" });
  await u.shows("the web link opened, the address not", (x) => x.opened === "https://example.com/x");
}
// what is typed reaches the pane's program (here: the tty echoes it), and shows
u.send({ op: "send", id: r1.id, text: "typed-in-r1" });
for (let i = 0; ; i++) {
  u.send({ op: "screen", id: r1.id });
  const sc = await u.until("screen", (m) => m.id === r1.id);
  if (sc.text.includes("typed-in-r1")) break;
  if (i > 50) fail("typing should show in the pane", sc.text);
  await Bun.sleep(100);
}

// --- the keys: today's, with no Ctrl-b in front, pressed while a terminal has the keyboard.
// They go through the window system's shortcut handling, where the terminal gets first say.
const key = async (keys: string) => { u.send({ op: "key", keys }); return u.until("keyed", (m) => m.keys === keys); };
const term = (x: any, id: string) => x.terminals.find((t: any) => t.id === id);
u.send({ op: "focus", id: r1.id });
await u.shows("r1 with the keyboard", (x) => term(x, r1.id)?.active === true);
const where = await key("Ctrl+Shift+Z");
if (!/Konsole|Terminal/.test(where.focus)) fail("the key should have been pressed inside a terminal", where);
await u.shows("Ctrl+Shift+Z zooms", (x) => term(x, r1.id)?.zoomed === true);
await key("Ctrl+Shift+Z");
await u.shows("and unzooms", (x) => term(x, r1.id)?.zoomed === false);
await key("Ctrl+M");
await u.shows("Ctrl+M minimises", (x) => term(x, r1.id)?.minimised === true);
u.send({ op: "minimise", id: r1.id, on: false });
await u.shows("restored and focused", (x) => term(x, r1.id)?.minimised === false && term(x, r1.id)?.active === true);
await key("Ctrl+Shift+O");
await u.shows("Ctrl+Shift+O moves to the next pane", (x) => x.terminals.find((t: any) => t.title === "r2")?.active === true);
await key("Ctrl+Shift+P");
await u.shows("Ctrl+Shift+P moves back", (x) => term(x, r1.id)?.active === true);
if ((await key("Ctrl+`")).focus !== "QTreeWidget") fail("Ctrl+` should put the keyboard in the project list");
if (!/Konsole|Terminal/.test((await key("Ctrl+`")).focus)) fail("Ctrl+` again should go back to the pane");
// the live preview of an entry the mouse rests on goes away once you type
u.send({ op: "hover", node: "r:demo/r2" });
await u.shows("r2's preview", (x) => x.preview === x.terminals.find((t: any) => t.title.startsWith("r2"))?.id);
await key("a");
await u.shows("typing dismisses the preview", (x) => x.preview === "");

// --- consoles: shells on this machine, not a project's, in a panel over the project
const run = (action: string) => u.send({ op: "run", action });
const dock = (x: any) => x.consoles.find((d: any) => d.tab === "_consoles");
const ctabs = (x: any) => (dock(x)?.tabs ?? []).join();
const conTmux = () => tmux("list-windows", "-t", "=my-claude-consoles", "-F", "#{window_name}").split("\n").filter(Boolean).join();
const conOf = (x: any, name: string) => x.terminals.find((t: any) => t.tab === "_consoles" && t.title === name);
const screenOf = async (id: string) => { u.send({ op: "screen", id }); return (await u.until("screen", (m) => m.id === id)).text as string; };
u.send({ op: "focus", id: r1.id });
await key("Ctrl+Shift+N");
l = await u.shows("Ctrl+Shift+N: console1 up over demo, with the keyboard", (x) => ctabs(x) === "console1" && dock(x).visible && conOf(x, "console1")?.active === true);
if (conTmux() !== "console1") fail("console1 should be a window of the consoles' session", conTmux());
if (!l.nodes.some((n: any) => n.id === "c:_consoles" && n.badge === "1")) fail("the list's Consoles entry should count it", l.nodes);
if (titles(l, "demo") !== "r1,r2") fail("a console is no pane of the project", titles(l, "demo"));
const c1 = conOf(l, "console1");
if (native) await u.shows("console1 live", (x) => conOf(x, "console1")?.live === true);
u.send({ op: "send", id: c1.id, text: "echo in-$((6*7))-console\r" });
for (let i = 0; !(await screenOf(c1.id)).includes("in-42-console"); i++) if (i > 60) fail("typing into a console should run in its shell", await screenOf(c1.id)); else await Bun.sleep(100);
await key("Ctrl+Shift+N");
l = await u.shows("console2, in front in the panel", (x) => ctabs(x) === "console1,console2" && dock(x).current === "console2");
const c2 = conOf(l, "console2");
run("host.console-next");
await u.shows("the next console: round to console1", (x) => dock(x).current === "console1");
// renamed: unique by name, a taken one refused (an error to read)
u.send({ op: "emit", event: { ev: "rename", id: c2.id, name: "build" } });
await u.shows("console2 renamed", (x) => ctabs(x) === "console1,build");
if (conTmux() !== "console1,build") fail("the console's tmux window should carry its name", conTmux());
u.send({ op: "emit", event: { ev: "rename", id: c2.id, name: "console1" } });
l = await u.shows("a taken name refused, with an error", (x) => x.asks.length > 0);
if (!dock(l).visible) fail("a dialog over the consoles should not put their panel away");
u.send({ op: "answer", id: l.asks[0], cancelled: true });
if (conTmux() !== "console1,build") fail("two consoles must never share a name", conTmux());
// each console an entry of its own under Consoles: renamed there (F2), a click goes to it
const conNode = (x: any, id: string) => x.nodes.find((n: any) => n.id === `c:${id}`);
await u.shows("console1 and build listed under Consoles", (x) => conNode(x, c1.id)?.label === "console1" && conNode(x, c2.id)?.label === "build");
// any name a person types, spaces and all
u.send({ op: "emit", event: { ev: "rename", node: `c:${c2.id}`, name: "fedora upgrade" } });
await u.shows("build renamed from the list", (x) => ctabs(x) === "console1,fedora upgrade" && conNode(x, c2.id)?.label === "fedora upgrade");
if (conTmux() !== "console1,fedora upgrade") fail("a console renamed in the list should carry the name in tmux", conTmux());
u.send({ op: "emit", event: { ev: "rename", node: `c:${c2.id}`, name: "build" } });
await u.shows("and back", (x) => ctabs(x) === "console1,build");
u.send({ op: "sidebar" }); u.send({ op: "sidebar", select: `c:${c2.id}` });
if ((await key("F2")).focus !== "QLineEdit") fail("F2 on a console's entry should open its name for editing");
await key("Escape");
// a name longer than a console may have stops at the box (32), nothing to refuse: in the list,
// and in the panel's own rename box
u.send({ op: "sidebar", select: `c:${c2.id}` });
await key("F2");
for (let i = 0; i < 40; i++) await key("x");
await key("Return");
await u.shows("40 typed in the list, 32 kept", (x) => ctabs(x) === `console1,${"x".repeat(32)}`);
if ((await u.list()).asks.length) fail("a long console name should be cut at the box, not refused");
u.send({ op: "focus", id: c2.id });
await u.shows("its console with the keyboard", (x) => conOf(x, "x".repeat(32))?.active === true);
run("host.console-rename");
{
  let f = "";
  for (let i = 0; i < 50 && f !== "QLineEdit"; i++) { f = (await key("Shift")).focus; if (f !== "QLineEdit") await Bun.sleep(100); }
  if (f !== "QLineEdit") fail("the panel's rename box should open with the keyboard", { focus: f, dialogs: (await u.list()).dialogsShown });
}
await key("Ctrl+A");
for (let i = 0; i < 40; i++) await key("y");
await key("Return");
await u.shows("40 typed in the panel's box, 32 kept", (x) => ctabs(x) === `console1,${"y".repeat(32)}`);
if ((await u.list()).asks.length) fail("a long console name should be cut at the panel's box, not refused");
u.send({ op: "emit", event: { ev: "rename", node: `c:${c2.id}`, name: "build" } });
await u.shows("build again", (x) => ctabs(x) === "console1,build");
u.send({ op: "sidebar", select: `c:${c2.id}` }); u.send({ op: "emit", event: { ev: "select", node: `c:${c2.id}` } });
await u.shows("a click on build's entry: build in front, with the keyboard", (x) => dock(x).visible && dock(x).current === "build" && conOf(x, "build")?.active === true);
// the panel: maximised and back; Ctrl+M puts it away (it has no strip to shrink to)
u.send({ op: "focus", id: c1.id });
await key("Ctrl+Shift+Z");
await u.shows("maximised", (x) => dock(x).maximised === true);
await key("Ctrl+Shift+Z");
await u.shows("restored", (x) => dock(x).maximised === false);
await key("Ctrl+M");
await u.shows("Ctrl+M: the panel put away, its consoles kept", (x) => !dock(x).visible && dock(x).count === 2);
u.send({ op: "focus", id: c1.id });
await u.shows("back with the keyboard", (x) => dock(x).visible && conOf(x, "console1")?.active === true);
// the keyboard elsewhere in the window puts it away too, unless it is pinned
u.send({ op: "focus", id: r1.id });
await u.shows("r1 with the keyboard: the panel gone", (x) => !dock(x).visible && term(x, r1.id)?.active === true);
u.send({ op: "focus", id: c1.id });
await u.shows("console1 again", (x) => dock(x).visible && conOf(x, "console1")?.active === true);
run("host.console-pin");
await u.shows("pinned", (x) => dock(x).pinned === true);
u.send({ op: "focus", id: r1.id });
await u.shows("pinned: it stays with the keyboard elsewhere", (x) => dock(x).visible && term(x, r1.id)?.active === true);
run("host.console-pin");
await u.shows("unpinned", (x) => dock(x).pinned === false);
u.send({ op: "focus", id: c1.id });
await u.shows("console1 with the keyboard", (x) => dock(x).visible && conOf(x, "console1")?.active === true);
// paths in a pane: underlined under the mouse, Ctrl+click opens one from the pane's folder
{
  const plan = join(process.env.HOME!, "docs/plan.md");
  mkdirSync(dirname(plan), { recursive: true }); writeFileSync(plan, "# plan\n");
  u.send({ op: "send", id: c1.id, text: "clear; echo 'see docs/plan.md, docs/nope.md or https://example.com/x'\r" });
  let row = -1, scr = "";
  for (let i = 0; i < 60 && row < 0; i++) { scr = await screenOf(c1.id); row = scr.split("\n").findIndex((l) => l.startsWith("see docs/plan.md")); if (row < 0) await Bun.sleep(100); }
  if (row < 0) fail("the paths should be on console1's screen", scr);
  const line = scr.split("\n")[row];
  const mouse = async (col: number, click = false) => { u.send({ op: "mouse", id: c1.id, row, col, click }); return u.until("moused"); };
  let mo = await mouse(line.indexOf("plan.md"));
  if (mo.mark !== "docs/plan.md") fail("a path under the mouse should be underlined", mo);
  mo = await mouse(line.indexOf("example.com"));
  if (!mo.hotspot || mo.mark) fail("over a URL: the terminal's own link at that very cell, no path", mo);
  await mouse(line.indexOf("plan.md"), true);
  await u.shows("Ctrl+click opened docs/plan.md from console1's folder", (x) => x.opened === `file://${plan}`);
  await mouse(line.indexOf("nope.md"), true);
  await Bun.sleep(500);
  if ((await u.list()).opened !== `file://${plan}`) fail("a path that is not there opens nothing");
}
// show/hide: off the view, the consoles live on; back without a new one
run("host.consoles");
await u.shows("the panel off demo", (x) => dock(x).visible === false && dock(x).count === 2);
if (conTmux() !== "console1,build") fail("hiding the panel must not end its consoles", conTmux());
run("host.consoles");
await u.shows("the panel back, no new console", (x) => dock(x).visible && ctabs(x) === "console1,build");
// Ctrl+W in a console closes it (an idle shell: no question); exiting its shell does too
u.send({ op: "focus", id: c2.id });
await key("Ctrl+W");
await u.shows("build closed", (x) => ctabs(x) === "console1");
if (conTmux() !== "console1") fail("closing a console should end it", conTmux());
u.send({ op: "send", id: c1.id, text: "exit\r" });
await u.shows("console1 gone with its shell, the panel with it", (x) => !dock(x) || (dock(x).count === 0 && !dock(x).visible));
await u.shows("the Consoles entry stays, empty", (x) => x.nodes.some((n: any) => n.id === "c:_consoles" && n.badge === ""));
// show/hide with none: one is opened (the list's entry does the same)
run("host.consoles");
await u.shows("show/hide opened console1", (x) => ctabs(x) === "console1" && dock(x).visible);
run("host.consoles");
await u.shows("and hid it", (x) => !dock(x).visible);
u.send({ op: "emit", event: { ev: "activate", node: "c:_consoles" } });
l = await u.shows("the list's entry shows it again, still one", (x) => dock(x).visible && ctabs(x) === "console1");
// (none left for what follows, which counts what the window holds in tmux)
u.send({ op: "send", id: conOf(l, "console1").id, text: "exit\r" });
await u.shows("no consoles", (x) => !dock(x) || dock(x).count === 0);
// "Shell in its environment" clicked with Shift held: the peer's shell as a console, over
// whatever is in front, not a pane of the project
{
  u.send({ op: "sidebar" }); u.send({ op: "sidebar", select: "r:demo/r1" });
  await u.shows("r1 highlighted: its shell button on", (x) => x.toolbar?.find((t: any) => t.id === "pane.shell")?.enabled === true);
  u.send({ op: "toolclick", action: "pane.shell", shift: true });
  await u.until("toolclicked");
  l = await u.shows("Shift+click: r1's shell as a console, with the keyboard", (x) => ctabs(x) === "r1" && dock(x).visible && conOf(x, "r1")?.active === true);
  if (titles(l, "demo").includes("shell:")) fail("a shell opened with Shift is no pane of the project", titles(l, "demo"));
  const rc = conOf(l, "r1");
  for (let i = 0; !(await screenOf(rc.id)).includes("host shell in demo/r1"); i++) if (i > 60) fail("the console should run r1's shell", await screenOf(rc.id)); else await Bun.sleep(100);
  // the menu's own entry for it (a key can be given in Settings): a second, named apart
  u.send({ op: "focus", id: r1.id });
  await u.shows("r1 with the keyboard", (x) => term(x, r1.id)?.active === true);
  run("pane.shellconsole");
  l = await u.shows("Shell as a console from the menu: r1 2", (x) => ctabs(x) === "r1,r1 2" && conOf(x, "r1 2")?.active === true);
  for (const c of ["r1", "r1 2"]) u.send({ op: "send", id: conOf(l, c).id, text: "exit\r" });
  await u.shows("no consoles again", (x) => !dock(x) || dock(x).count === 0);
}
for (let i = 0; i < 40 && controls().length > 1; i++) await Bun.sleep(100);
u.send({ op: "focus", id: r1.id });

// --- Ctrl+Shift+H on r1: a shell, as a pane of its own, focused
await key("Ctrl+Shift+H");
l = await u.shows("a shell pane", (x) => titles(x) === "r1,r2,shell:r1");
const shell = l.terminals.find((t: any) => t.title === "shell:r1");
await u.shows("the shell focused", (x) => x.terminals.find((t: any) => t.id === shell.id)?.active === true);
// in the sidebar under r1, as a shell (an icon says host or container; no repo in the label)
await u.shows("the shell in the sidebar", (x) => x.nodes.some((n: any) => n.id === `t:demo/${shell.id.split("/").pop()}` || (n.id.startsWith("t:demo/") && /shell$/.test(n.label))));
// --- Ctrl+Shift+X on it: while it runs something it asks (cancel keeps it); idle, it just goes
{
  const pane = shell.id.split("/").pop();
  u.send({ op: "send", id: shell.id, text: "sleep 300\r" });
  for (let i = 0; i < 50 && tmux("display-message", "-p", "-t", pane, "#{pane_current_command}") !== "sleep"; i++) await Bun.sleep(100);
  await key("Ctrl+Shift+X");
  await u.answer(null);
  await Bun.sleep(500);
  if (titles(await u.list()) !== "r1,r2,shell:r1") fail("a cancelled close closed");
  u.send({ op: "send", id: shell.id, text: "\u0003" });
  for (let i = 0; i < 50 && tmux("display-message", "-p", "-t", pane, "#{pane_current_command}") === "sleep"; i++) await Bun.sleep(100);
  u.send({ op: "focus", id: shell.id });
  await key("Ctrl+Shift+X");
  await u.shows("the idle shell gone, nothing asked", (x) => titles(x) === "r1,r2" && x.asks.length === 0);
}
if (record("demo").peers.length !== 2) fail("closing a shell must not remove a peer");

// --- add a repo from the sidebar, then remove it: one linked from elsewhere goes at once and stays
// on disk; a clone is deleted, and asks first when it holds work nothing else has (cancel keeps it)
u.act("project.add", { node: "p:demo" });
await u.answer({ spec: join(tmp, "r3"), ports: "20808  8080:80" });
l = await u.shows("r3 added", (x) => titles(x) === "r1,r2,r3");
if (JSON.stringify(record("demo").peers.find((x: any) => x.repo === "r3")?.ports) !== '["20808","8080:80"]') fail("the dialog's ports should be kept on the repo", record("demo"));
// on a peer's pane: removes the peer, asked first even when nothing would be lost
u.act("pane.close", { id: l.terminals.find((t: any) => t.title === "r3").id, focus: "term", tab: "demo" });
await u.answer(null);
await Bun.sleep(500);
if (!record("demo").peers.some((x: any) => x.repo === "r3")) fail("a cancelled close removed r3");
u.act("pane.close", { id: l.terminals.find((t: any) => t.title === "r3").id, focus: "term", tab: "demo" });
await u.answer({});
await u.shows("r3 removed", (x) => titles(x) === "r1,r2");
if (!existsSync(join(tmp, "r3"))) fail("a linked repo must stay on disk");
{
  const git = (...a: string[]) => { if (Bun.spawnSync(["git", ...a]).exitCode !== 0) fail(`git ${a.join(" ")}`); };
  git("init", "-q", "-b", "main", join(tmp, "upstream"));
  git("-C", join(tmp, "upstream"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
  git("clone", "-q", "--bare", join(tmp, "upstream"), join(tmp, "origin.git"));
  u.act("project.add", { node: "p:demo" });
  await u.answer({ spec: "file://" + join(tmp, "origin.git") });
  await u.shows("the clone added", (x) => titles(x) === "r1,r2,origin");
  const clone = join(root, "projects", "demo", "origin");
  writeFileSync(join(clone, "wip"), "x");
  u.act("peer.remove", { node: "r:demo/origin" });
  await u.answer(null);
  await Bun.sleep(500);
  if (!record("demo").peers.some((x: any) => x.repo === "origin") || !existsSync(join(clone, "wip"))) fail("a cancelled removal removed");
  u.act("peer.remove", { node: "r:demo/origin" });
  await u.answer({});
  await u.shows("the clone removed", (x) => titles(x) === "r1,r2");
  for (let i = 0; i < 50 && existsSync(clone); i++) await Bun.sleep(100);
  if (existsSync(clone)) fail("a removed clone should be off the disk");
}
if (record("demo").peers.length !== 2 || record("demo").removed?.[0]?.repo !== "r3") fail("removal not recorded", record("demo"));
u.act("project.ticket", { node: "p:demo" });
await u.answer({ ticket: "abc-5" });
for (let i = 0; i < 40 && record("demo").ticket !== "ABC-5"; i++) await Bun.sleep(100);
if (record("demo").ticket !== "ABC-5") fail("ticket not set");
// lead: the pane's title carries the star
u.act("peer.lead", { node: "r:demo/r2" });
await u.answer({ goal: "ship" });
await u.shows("r2 marked lead", (x) => titles(x) === "r1,r2 ★");

// --- an error is shown, not swallowed: a bad repo spec
u.act("project.add", { node: "p:demo" });
await u.answer({ spec: join(tmp, "does-not-exist") + "/" });
l = await u.shows("an error dialog", (x) => x.asks.length > 0);
u.send({ op: "answer", id: l.asks[0], cancelled: true });

// --- what the window holds on to in tmux goes away under it (a view detached with
// prefix+d, the control client thrown out): the panes come back by themselves
const before = l.terminals.map((t: any) => t.id).join();
if (native) {
  // the window's own client is thrown out: its terminals stay, scrollback and all, and a
  // new client takes over
  const was = controls()[0].split(" ")[2];
  tmux("detach-client", "-t", was);
  await u.until("reattached", (m) => m.session === "mc-demo", "the window attached again");
  if (controls().some((c) => c.split(" ")[2] === was)) fail("the old control client should be gone", controls());
} else {
  tmux("kill-session", "-t", `=${views()[0].split(" ")[0]}`);
  const gone = await u.until("exited");
  await u.until("opened", (m) => m.id === gone.id, "the pane reopened");
}
await u.shows("the panes back in their places", (x) => x.terminals.map((t: any) => t.id).join() === before && (!native || x.terminals.every((t: any) => t.live)));
if (native) {
  // and it still shows what was typed before
  u.send({ op: "screen", id: r1.id });
  const sc = await u.until("screen", (m) => m.id === r1.id);
  if (!sc.text.includes("typed-in-r1")) fail("the pane should show what it showed before the client was lost", sc.text);
}
for (let i = 0; i < 40 && attached().length < (native ? 1 : 2); i++) await Bun.sleep(100);
if (attached().length !== (native ? 1 : 2)) fail("not reattached", attached());

// --- the driver dies: the window keeps its terminals, brings it back, and it works again
// Not the window: its own command line carries the driver's as an argument.
const drv = sh("pgrep", ["-f", `${root}/src/cli.ts _gui`]).split("\n").filter((pid) => pid && Number(pid) !== host!.pid && sh("cat", [`/proc/${pid}/comm`]) !== "mc-term");
if (!drv.length) fail("no driver process");
for (const pid of drv) process.kill(Number(pid), "SIGKILL");
await Bun.sleep(300);
l = await u.list();
if (l.terminals.map((t: any) => t.id).join() !== before) fail("terminals must survive the driver", l.terminals);
u.act("project.ticket", { node: "p:demo" });
await u.answer({ ticket: "" });
for (let i = 0; i < 60 && record("demo").ticket; i++) await Bun.sleep(100);
if (record("demo").ticket) fail("the restarted driver did not act");
l = await u.list();
if (l.terminals.map((t: any) => t.id).join() !== before) fail("the restarted driver reopened what was there", l.terminals);

// --- closing a tab hides the project, nothing more; activating its entry brings it back
u.send({ op: "emit", event: { ev: "tab-close", tab: "demo" } });
await u.shows("no tab", (x) => x.tabs.length === 0 && x.terminals.length === 0);
for (let i = 0; i < 40 && attached().length; i++) await Bun.sleep(100);
if (attached().length) fail("nothing should stay attached behind a closed tab", attached());
const paneTitles = () => tmux("list-panes", "-s", "-t", "=mc-demo", "-F", "#{pane_title}").split("\n").sort().join();
// ...and is handed back to the terminal UI as it was: one tiled window, the side panel
for (let i = 0; i < 60 && paneTitles() !== "my-claude-panel,r1,r2"; i++) await Bun.sleep(100);
if (paneTitles() !== "my-claude-panel,r1,r2" || record("demo").layout) fail("a project without a tab should be back in the grid layout, still running", { panes: paneTitles(), layout: record("demo").layout });
u.send({ op: "emit", event: { ev: "activate", node: "p:demo" } });
await u.shows("demo back", (x) => titles(x) === "r1,r2 ★");

// --- a new project from the dialog: created, repos added, started, shown
u.act("app.new");
await u.answer({ name: "Second One", repos: join(tmp, "r3"), goal: "g", mode: "per-repo", color: "green" });
l = await u.shows("second-one with r3, in front (nobody moved meanwhile)", (x) => titles(x, "second-one") === "r3" && x.tabs.join() === "demo,second-one" && x.current === "second-one", 30000);
const cur = l.current;
// Ctrl+Tab: back where the keyboard was before, as a browser's back; Ctrl+Shift+Tab forward again
{
  const ts = (await u.list()).terminals;
  const pane = (tab: string, title: string) => ts.find((t: any) => t.tab === tab && t.title.startsWith(title)).id;
  const d1 = pane("demo", "r1"), d2 = pane("demo", "r2"), s3 = pane(cur, "r3");
  const at = (id: string) => (x: any) => term(x, id)?.active === true;
  await key("Shift"); // the window active again after the new project's dialog
  u.send({ op: "focus", id: d1 }); await u.shows("demo's r1", at(d1));
  u.send({ op: "focus", id: d2 }); await u.shows("demo's r2", at(d2));
  u.send({ op: "focus", id: s3 }); await u.shows("second-one's r3", (x) => x.current === cur && at(s3)(x));
  await key("Ctrl+Tab");
  await u.shows("Ctrl+Tab: back to demo's r2, where the keyboard was", (x) => x.current === "demo" && at(d2)(x));
  await key("Ctrl+Tab");
  await u.shows("Ctrl+Tab again: further back, r1", at(d1));
  await key("Ctrl+Shift+Tab");
  await u.shows("Ctrl+Shift+Tab: forward to r2", at(d2));
  await key("Ctrl+Shift+Tab");
  await u.shows("Ctrl+Shift+Tab: forward to second-one's r3", (x) => x.current === cur && at(s3)(x));
}
// the next project in the bar's order is Ctrl+PgDown, round past the last
await key("Ctrl+PgDown");
await u.shows("Ctrl+PgDown goes to the next project", (x) => x.current !== cur);
await key("Ctrl+PgDown");
await u.shows("Ctrl+PgDown comes round to the first project", (x) => x.current === cur);
if (record("second-one").peers[0].repo !== "r3" || record("second-one").color !== "green") fail("new project record", record("second-one"));
// any colour, not only the named ones: the field takes #rrggbb, or a swatch scrubbed with the
// mouse held: left/right turns the hue, up/down goes through that colour's spectrum, the wheel
// its saturation; the field follows live
{
  const hsl = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    const h = d === 0 ? 0 : mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    return { h: (h + 360) % 360, s, l };
  };
  u.act("project.color", { node: "p:second-one" });
  const dlg = (await u.shows("the colour dialog", (x) => x.asks.length > 0)).asks[0];
  const scrub = async (o: object) => { u.send({ op: "scrub", dialog: dlg, key: "color", ...o }); return (await u.until("scrubbed")).value as string; };
  if ((await scrub({ swatch: 2 })) !== "#87d787") fail("a click on a swatch should take its colour (green)");
  const blue = hsl("#5fafff");
  let v = await scrub({ swatch: 0, dx: 60 });
  if (Math.abs((hsl(v).h - blue.h + 360) % 360 - 60) > 4) fail("dragging 60px right should turn the hue 60 degrees", { v, h: hsl(v).h, from: blue.h });
  v = await scrub({ swatch: 0, dy: -40 });
  if (!(hsl(v).l > blue.l + 0.1)) fail("dragging up should make it lighter", { v, l: hsl(v).l, from: blue.l });
  v = await scrub({ swatch: 1, wheel: -3 });
  if (!(hsl(v).s < hsl("#ff8700").s - 0.1)) fail("the wheel should take saturation off", { v, s: hsl(v).s });
  const picked = await scrub({ swatch: 4, dx: 20, dy: 10 });
  u.send({ op: "type", dialog: dlg, text: "", enter: true }); // Enter, as the user would: the field's own value goes
  await u.until("typed");
  await u.shows("the colour dialog closed", (x) => !x.asks.includes(dlg));
  for (let i = 0; i < 50 && record("second-one").color !== picked; i++) await Bun.sleep(100);
  if (record("second-one").color !== picked) fail("the scrubbed colour should be the project's", { picked, rec: record("second-one").color });
  await key("Shift"); // (answered by message, not a click on OK: the window takes the keyboard back as a click leaves it)
}
// consoles pinned: over every project; unpinned, gone once the keyboard leaves them
u.send({ op: "tab", tab: "demo", focus: true });
await u.shows("demo in front", (x) => x.current === "demo");
run("host.consoles");
l = await u.shows("a console over demo", (x) => dock(x)?.visible && dock(x).count === 1);
const con1 = l.terminals.find((t: any) => t.tab === "_consoles").id;
u.send({ op: "tab", tab: "second-one", focus: true });
await u.shows("second-one in front, the consoles not over it", (x) => x.current === "second-one" && dock(x) && !dock(x).visible);
run("host.console-pin");
await u.shows("pinned: over second-one", (x) => dock(x).visible && dock(x).pinned);
u.send({ op: "tab", tab: "demo", focus: true });
await u.shows("and over demo", (x) => x.current === "demo" && dock(x).visible);
u.send({ op: "focus", id: con1 });
await u.shows("the console with the keyboard", (x) => term(x, con1)?.active === true);
run("host.console-pin");
await u.shows("unpinned, still up over demo", (x) => x.current === "demo" && dock(x).visible && !dock(x).pinned);
u.send({ op: "tab", tab: "second-one", focus: true });
await u.shows("the keyboard off to second-one: not over it", (x) => x.current === "second-one" && !dock(x).visible);
u.send({ op: "tab", tab: "demo", focus: true });
await u.shows("demo in front again", (x) => x.current === "demo");
await Bun.sleep(300);
if (dock(await u.list()).visible) fail("an unpinned panel the keyboard left should be gone from demo too");
u.send({ op: "send", id: con1, text: "exit\r" });
await u.shows("no consoles", (x) => !dock(x) || dock(x).count === 0);
// a plan over an agent's pane: shown over its tab only; a question comes back with the selection
u.send({ op: "tab", tab: "demo", focus: true });
u.send({ op: "plan", id: r1.id, tab: "demo", path: "docs/plan.md", agent: "r1", text: "# Plan\n\n## Task 3\n\n- One **reactor** per disk\n" });
await u.shows("the plan over demo", (x) => x.plans?.some((p: any) => p.id === r1.id && p.visible && p.text.includes("One reactor per disk")));
u.send({ op: "plan-select", id: r1.id, text: "reactor per disk" });
for (const c of "why?") await key(c);
await key("Return");
{
  const ask = await u.until("plan-ask");
  if (ask.id !== r1.id || ask.selection !== "reactor per disk" || ask.question !== "why?" || ask.path !== "docs/plan.md") fail("the question should come back with the selection", ask);
}
u.send({ op: "plan", id: r1.id, tab: "demo", path: "docs/plan.md", agent: "r1", text: "# Plan\n\n- Two reactors\n" });
await u.shows("the plan updated in place", (x) => x.plans?.length === 1 && x.plans[0].text.includes("Two reactors"));
u.send({ op: "tab", tab: "second-one", focus: true });
await u.shows("not over another project", (x) => x.current === "second-one" && !x.plans[0].visible);
u.send({ op: "tab", tab: "demo", focus: true });
await u.shows("back over demo", (x) => x.current === "demo" && x.plans[0].visible);
u.send({ op: "plan-close", id: r1.id });
await u.shows("closed", (x) => !x.plans?.length);
// review end to end: asked for from inside r1, a question lands in r1's pane, an edit reloads
{
  const plan = join(tmp, "r1/docs/plan.md");
  mkdirSync(dirname(plan), { recursive: true }); writeFileSync(plan, "# Plan\n\n## Task 3\n\n- One **reactor** per disk\n");
  const review = (p: string) => Bun.spawnSync(["bun", join(root, "src/cli.ts"), "review", p], { cwd: join(tmp, "r1"), env: { ...process.env, MY_CLAUDE_PROJECT: "demo", MY_CLAUDE_PEER: "r1" } });
  const waitScreen = async (id: string, has: string, what: string) => {
    for (let i = 0; i < 100; i++) { if ((await screenOf(id)).includes(has)) return; await Bun.sleep(100); }
    fail(what, await screenOf(id));
  };
  u.send({ op: "tab", tab: "second-one", focus: true });
  await u.shows("second-one in front", (x) => x.current === "second-one");
  review("docs/plan.md");
  await u.shows("the plan over r1, demo brought to the front", (x) => x.current === "demo" && x.plans?.some((p: any) => p.id === r1.id && p.path === "docs/plan.md" && p.visible), 20000);
  u.send({ op: "plan-select", id: r1.id, text: "reactor per disk" });
  for (const c of "why?") await key(c);
  await key("Return");
  await waitScreen(r1.id, "[review] docs/plan.md:5", "the question should land in r1's pane, with the line");
  writeFileSync(plan, "# Plan\n\n- Two reactors\n");
  await u.shows("the agent's edit shown", (x) => x.plans?.[0]?.text.includes("Two reactors"), 20000);
  mkdirSync(join(tmp, "r1/docs2"), { recursive: true }); writeFileSync(join(tmp, "r1/docs2/other.md"), "# Other\n");
  review("docs2/other.md");
  await u.shows("a second plan replaces the first", (x) => x.plans?.length === 1 && x.plans[0].path === "docs2/other.md", 20000);
  u.send({ op: "plan-close", id: r1.id });
  await u.shows("closed", (x) => !x.plans?.length);
  // a request for a path the driver cannot read (another filesystem): no panel, the request used up
  mkdirSync(join(root, "projects/demo/.review"), { recursive: true });
  writeFileSync(join(root, "projects/demo/.review/r1"), join(tmp, "r1/not-here.md"));
  for (let i = 0; i < 60 && existsSync(join(root, "projects/demo/.review/r1")); i++) await Bun.sleep(100);
  await Bun.sleep(300);
  if (existsSync(join(root, "projects/demo/.review/r1")) || (await u.list()).plans?.length) fail("an unreadable plan should be said, not shown or left waiting");
  // Ctrl+click on a .md path in r1's pane: the plan panel, not the desktop app
  const before = (await u.list()).opened;
  u.send({ op: "send", id: r1.id, text: " docs/plan.md" });
  let row = -1, col = -1, scr = "";
  for (let i = 0; i < 60 && row < 0; i++) {
    scr = await screenOf(r1.id);
    const lines = scr.split("\n");
    for (let k = lines.length - 1; k >= 0 && row < 0; k--) if (lines[k].endsWith(" docs/plan.md")) { row = k; col = lines[k].lastIndexOf("plan.md"); }
    if (row < 0) await Bun.sleep(100);
  }
  if (row < 0) fail("docs/plan.md should be on r1's screen", scr);
  u.send({ op: "mouse", id: r1.id, row, col, click: true });
  await u.until("moused");
  await u.shows("Ctrl+click on a plan opened its panel", (x) => x.plans?.some((p: any) => p.id === r1.id && p.path === "docs/plan.md"), 20000);
  if ((await u.list()).opened !== before) fail("a .md in an agent's pane should open in the panel, not the desktop app");
  u.send({ op: "plan-close", id: r1.id });
  await u.shows("closed again", (x) => !x.plans?.length);
}
// focus history, as a browser's: every place the keyboard went, with the view as it was left
// there; the mouse's back and forward buttons walk it
{
  const button = async (b: string) => { u.send({ op: "button", button: b }); await u.until("buttoned"); };
  u.send({ op: "tab", tab: "demo", focus: true });
  u.send({ op: "focus", id: r1.id });
  await u.shows("r1 with the keyboard", (x) => x.current === "demo" && term(x, r1.id)?.active === true);
  u.send({ op: "zoom", id: r1.id, on: true });
  await u.shows("r1 zoomed", (x) => term(x, r1.id)?.zoomed === true);
  const r2id = (await u.list()).terminals.find((t: any) => t.tab === "demo" && t.id !== r1.id).id;
  u.send({ op: "focus", id: r2id });
  await u.shows("r2 with the keyboard", (x) => term(x, r2id)?.active === true && term(x, r1.id)?.zoomed === false);
  u.send({ op: "tab", tab: "second-one", focus: true });
  await u.shows("second-one", (x) => x.current === "second-one");
  await button("back");
  await u.shows("back: r2, on demo", (x) => x.current === "demo" && term(x, r2id)?.active === true);
  await button("back");
  await u.shows("back: r1, zoomed as it was left", (x) => term(x, r1.id)?.active === true && term(x, r1.id)?.zoomed === true);
  await button("forward");
  await u.shows("forward: r2, r1 no longer zoomed", (x) => term(x, r2id)?.active === true && term(x, r1.id)?.zoomed === false);
  await button("forward");
  await u.shows("forward: second-one", (x) => x.current === "second-one");
  u.send({ op: "tab", tab: "demo", focus: true });
}
// --- more panes than fit: a shell on demo's second screen is still on screen on coming back
u.send({ op: "look", perGroup: 2 });
u.send({ op: "focus", id: l.terminals.find((t: any) => t.tab === "demo" && t.title === "r1").id });
await key("Ctrl+Shift+H");
l = await u.shows("a shell past demo's first screen", (x) => /^r1,r2( ★)?,shell:r1$/.test(titles(x, "demo")) && x.terminals.find((t: any) => t.title === "shell:r1")?.active === true);
{
  const sub = l.terminals.find((t: any) => t.title === "shell:r1");
  const onSub = (x: any) => x.current === "demo" && term(x, sub.id)?.onScreen === true;
  // a click on an entry: the list takes the keyboard and its current entry changes, and the driver hears of it
  const click = (node: string) => { u.send({ op: "sidebar" }); u.send({ op: "sidebar", select: node }); u.send({ op: "emit", event: { ev: "select", node } }); };
  const away = async (how: string, go: () => Promise<unknown> | void, back: () => Promise<unknown> | void) => {
    u.send({ op: "focus", id: sub.id });
    await u.shows(`${how}: the shell on screen`, (x) => onSub(x) && term(x, sub.id).active);
    await go();
    await u.shows(`${how}: second-one in front`, (x) => x.current === "second-one");
    await back();
    await u.shows(`${how}: back on demo, the shell still on screen`, onSub);
  };
  await away("clicks in the list", () => click("p:second-one"), () => click("p:demo"));
  await away("Ctrl+PgDown, Ctrl+Tab back", () => key("Ctrl+PgDown"), () => key("Ctrl+Tab"));
  await away("the tabs", () => { u.send({ op: "tab", tab: "second-one", focus: true }); }, () => { u.send({ op: "tab", tab: "demo", focus: true }); });
  await away("walking the list", () => { u.send({ op: "sidebar" }); u.send({ op: "sidebar", select: "p:second-one" }); }, () => { u.send({ op: "sidebar", select: "p:demo" }); });
  u.send({ op: "send", id: sub.id, text: "exit\r" });
  await u.shows("the shell gone", (x) => !titles(x, "demo").includes("shell:"));
}
u.send({ op: "look", perGroup: 4 });
// a project started behind the window's back (the CLI, an agent) gets its tab too
sh("bun", [join(root, "src/cli.ts"), "new", "third"]); sh("bun", [join(root, "src/cli.ts"), "add", "third", join(tmp, "r4")]); sh("bun", [join(root, "src/cli.ts"), "up", "third", "--no-attach"]);
await u.shows("third appears", (x) => x.tabs.join() === "demo,second-one,third" && titles(x, "third") === "r4");
// bring one down: its tab, its views and its session go
u.act("project.down", { node: "p:second-one" });
await u.answer({});
await u.shows("second-one down", (x) => x.tabs.join() === "demo,third");
if (tmux("list-sessions", "-F", "#{session_name}").includes("second-one")) fail("down left sessions", tmux("list-sessions", "-F", "#{session_name}"));
u.act("project.delete", { node: "p:third" }); // nothing of its would be lost: nothing to ask
await u.shows("third deleted", (x) => x.tabs.join() === "demo" && !x.nodes.some((n: any) => n.id === "p:third"));
// and Undelete brings it back (its choices are "<machine>|<trash dir>", "." being this one)
u.act("app.undelete");
{
  const dir = readdirSync(join(root, ".trash")).find((d) => d.endsWith("-third"));
  if (!dir) fail("third should be in the trash", readdirSync(join(root, ".trash")));
  await u.answer({ which: `.|${dir}` });
}
await u.shows("third undeleted", (x) => x.nodes.some((n: any) => n.id === "p:third"), 20000);
// one whose repo is cloned again: greyed, the repo animated, while that runs; a Start meanwhile waits
{
  const cli = (...a: string[]) => sh("bun", [join(root, "src/cli.ts"), ...a]);
  const up4 = join(tmp, "up4");
  sh("git", ["init", "-q", "-b", "main", up4]); sh("git", ["-C", up4, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"]);
  cli("new", "fourth"); cli("add", "fourth", `file://${up4}`); cli("delete", "fourth");
  writeFileSync(join(tmp, "hold-clones"), ""); // tests/gui.sh's git waits while this is there
  u.act("app.undelete");
  const dir = readdirSync(join(root, ".trash")).find((d) => d.endsWith("-fourth"));
  if (!dir) fail("fourth should be in the trash", readdirSync(join(root, ".trash")));
  await u.answer({ which: `.|${dir}` });
  const node = (x: any, id: string) => x.nodes.find((n: any) => n.id === id);
  await u.shows("fourth greyed, its repo greyed and animated while it is cloned", (x) => node(x, "p:fourth")?.dim === true && node(x, "r:fourth/up4")?.dim === true && node(x, "r:fourth/up4")?.state === "work", 20000);
  u.send({ op: "emit", event: { ev: "activate", node: "p:fourth" } });
  await Bun.sleep(1500);
  if ((await u.list()).tabs.includes("fourth")) fail("fourth started before its repo was cloned");
  rmSync(join(tmp, "hold-clones"));
  await u.shows("then started, on the whole clone", (x) => /^up4( ★)?$/.test(titles(x, "fourth")) && node(x, "p:fourth")?.dim === false, 30000);
  u.act("project.delete", { node: "p:fourth" });
  await u.shows("fourth deleted", (x) => !x.nodes.some((n: any) => n.id === "p:fourth"));
}
// a project still being set up (New project, or its first repo added): a Start meanwhile
// waits for its repos instead of calling it unconfigured; greyed until then
{
  const cli = (...a: string[]) => sh("bun", [join(root, "src/cli.ts"), ...a]);
  const origin = (n: string) => {
    const d = join(tmp, n);
    sh("git", ["init", "-q", "-b", "main", d]); sh("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"]);
    return `file://${d}`;
  };
  const driverLog = () => { try { return readFileSync(join(process.env.HOME!, ".cache/my-claude/gui-driver.log"), "utf8"); } catch { return ""; } };
  const node = (x: any, id: string) => x.nodes.find((n: any) => n.id === id);
  const startMidClone = async (name: string, repo: string) => {
    await u.shows(`${name} in the list while ${repo} is cloned`, (x) => !!node(x, `p:${name}`), 20000);
    u.send({ op: "emit", event: { ev: "activate", node: `p:${name}` } });
    await Bun.sleep(1000);
    if (driverLog().includes(`${name} is unconfigured`)) fail(`a Start while ${name} is being set up should wait for it, not call it unconfigured`);
    if (node(await u.list(), `p:${name}`)?.dim !== true) fail(`${name} should be greyed while it is set up`);
    rmSync(join(tmp, "hold-clones"));
    await u.shows(`then ${name} started`, (x) => new RegExp(`^${repo}( ★)?$`).test(titles(x, name)) && node(x, `p:${name}`)?.dim === false, 30000);
  };
  writeFileSync(join(tmp, "hold-clones"), "");
  u.act("app.new");
  await u.answer({ name: "fifth", repos: origin("up5"), mode: "per-repo", color: "green" });
  await startMidClone("fifth", "up5");
  cli("new", "sixth");
  await u.shows("sixth in the list", (x) => !!node(x, "p:sixth"));
  writeFileSync(join(tmp, "hold-clones"), "");
  u.act("project.add", { node: "p:sixth" });
  await u.answer({ spec: origin("up6") });
  await startMidClone("sixth", "up6");
  // what the user started and then left (a new project still cloning) does not take the
  // keyboard back when it is ready
  writeFileSync(join(tmp, "hold-clones"), "");
  u.send({ op: "tab", tab: "demo", focus: true });
  await u.shows("demo in front", (x) => x.current === "demo");
  u.act("app.new");
  await u.answer({ name: "eighth", repos: origin("up8"), mode: "per-repo", color: "green" });
  await u.shows("eighth in the list, cloning", (x) => !!node(x, "p:eighth"), 20000);
  const before = (await u.list()).terminals.find((t: any) => t.active)?.id;
  await key("Ctrl+Shift+O"); // the user moves on to the next pane, with the keyboard
  const moved = (await u.shows("the user on another pane", (x) => !!x.terminals.find((t: any) => t.active) && x.terminals.find((t: any) => t.active).id !== before)).terminals.find((t: any) => t.active).id;
  rmSync(join(tmp, "hold-clones"));
  await u.shows("eighth up, its tab there", (x) => x.tabs.includes("eighth") && /^up8/.test(titles(x, "eighth")), 30000);
  await Bun.sleep(1500);
  {
    const l = await u.list();
    const now = l.terminals.find((t: any) => t.active)?.id;
    if (l.current === "eighth" || now !== moved) fail("a project ready after the user moved on should not take the keyboard", { current: l.current, now, moved });
  }
  u.act("project.delete", { node: "p:eighth" });
  await u.shows("eighth deleted", (x) => !x.nodes.some((y: any) => y.id === "p:eighth"));
  // a repos line it cannot read is refused before the project is made, not after
  u.act("app.new");
  await u.answer({ name: "seventh", repos: "--branch dev up7", mode: "per-repo", color: "green" });
  await u.answer(null); // the error's own dialog
  if (!driverLog().includes("--branch before any repo")) fail("a bad repos line should be reported");
  if (existsSync(join(root, "projects", "seventh"))) fail("a bad repos line should leave no project behind");
  for (const n of ["fifth", "sixth"]) {
    u.act("project.delete", { node: `p:${n}` });
    await u.shows(`${n} deleted`, (x) => !x.nodes.some((y: any) => y.id === `p:${n}`));
  }
}

// --- a repo whose conversation is open in a Claude started by hand: starting the project
// asks to take it over, and taking over moves it into the window
const stranger = Bun.spawn([process.env.MY_CLAUDE_CLAUDE!], { cwd: join(tmp, "r5"), stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, FAKE_CLAUDE_LOG: join(tmp, "stranger.log") } });
sh("bun", [join(root, "src/cli.ts"), "new", "held"]); sh("bun", [join(root, "src/cli.ts"), "add", "held", join(tmp, "r5")]);
await u.shows("held in the list", (x) => x.nodes.some((n: any) => n.id === "p:held"));
u.send({ op: "emit", event: { ev: "activate", node: "p:held" } });
await u.shows("the take-over question", (x) => x.asks.length > 0);
await u.answer({});
await u.shows("held taken over, in the window", (x) => titles(x, "held") === "r5", 30000);
for (let i = 0; i < 50 && stranger.exitCode === null && stranger.signalCode === null; i++) await Bun.sleep(100);
if (stranger.exitCode === null && stranger.signalCode === null) { stranger.kill(); fail("taking over should have ended the session started by hand"); }
// adding a repo whose conversation is open elsewhere takes it over without asking
const stranger2 = Bun.spawn([process.env.MY_CLAUDE_CLAUDE!], { cwd: join(tmp, "r6"), stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, FAKE_CLAUDE_LOG: join(tmp, "stranger.log") } });
await Bun.sleep(300);
u.act("project.add", { node: "p:held" });
await u.answer({ spec: join(tmp, "r6") });
await u.shows("r6 added and taken over", (x) => titles(x, "held") === "r5,r6", 30000);
for (let i = 0; i < 50 && stranger2.exitCode === null && stranger2.signalCode === null; i++) await Bun.sleep(100);
if (stranger2.exitCode === null && stranger2.signalCode === null) { stranger2.kill(); fail("adding a repo should take over the session holding it"); }
u.act("project.delete", { node: "p:held" });
await u.shows("held deleted", (x) => !x.nodes.some((n: any) => n.id === "p:held"));

// --- the shortcut bar (F1, or Alt held): every key of what has the focus
await key("F1");
{
  const l2 = await u.shows("the shortcut bar", (x) => x.keyBar === true);
  for (const want of ["Ctrl+Tab", "Ctrl+W", "Ctrl+Shift+C", "Next project"]) if (!l2.keyBarText.includes(want)) fail(`the shortcut bar should list ${want}`, l2.keyBarText);
}
await key("F1");
await u.shows("the shortcut bar gone", (x) => x.keyBar === false, 5000);
// held: a tag on each pane, the tab bar and the list while F1 is down, gone when let go
u.send({ op: "key", keys: "F1", hold: 900 });
{
  const h = await u.until("held");
  if (h.badges < 3) fail("holding F1 should tag the tabs, the list and each pane", h);
  await u.shows("the tags gone after F1 is let go", (x) => x.badges === 0, 3000);
}

// --- the menu bar can stay hidden; Alt held brings it up, and it goes again after
u.send({ op: "look", menuPersist: false });
await u.shows("the menu bar hidden", (x) => x.menuBar === false, 3000);
u.send({ op: "key", keys: "Alt", hold: 700 });
{ const h = await u.until("held"); if (!h.menuBar) fail("holding Alt should show the hidden menu bar", h); }
await u.shows("the menu bar hidden again a few seconds after Alt", (x) => x.menuBar === false, 8000);
u.send({ op: "look", menuPersist: true });
await u.shows("the menu bar back for good", (x) => x.menuBar === true, 3000);

// --- a pane's own colour scheme: chosen in its menu, kept, given back when it opens again
{
  const t0 = (await u.list()).terminals.find((t: any) => t.title.startsWith("r1"));
  u.send({ op: "emit", event: { ev: "pane-scheme", id: t0.id, node: t0.node, scheme: "Solarized" } });
  await u.shows("r1 in Solarized", (x) => x.terminals.find((t: any) => t.id === t0.id)?.scheme === "Solarized", 15000);
  // its text size too; both reach the disk 5 seconds after the last change
  u.send({ op: "emit", event: { ev: "pane-text", id: t0.id, step: 3 } });
  const sf = join(process.env.HOME!, ".config", "my-claude", "settings.json");
  const read = () => { try { return JSON.parse(readFileSync(sf, "utf8")); } catch { return {}; } };
  await Bun.sleep(2000);
  if (read().gui?.paneText?.["demo/r1"] === 3) fail("saved too soon: it should wait 5 seconds after the last change");
  let kept: any = {};
  for (let i = 0; i < 80 && !((kept = read()).gui?.paneText?.["demo/r1"] === 3); i++) await Bun.sleep(100);
  if (kept.gui?.paneSchemes?.["demo/r1"] !== "Solarized" || kept.gui?.paneText?.["demo/r1"] !== 3) fail("the pane's scheme and text size should be kept in settings.json", kept.gui);
}

// --- the toolbar: a button greyed when what is highlighted is not for it
{
  const on = (x: any, id: string) => x.toolbar?.find((t: any) => t.id === id)?.enabled;
  u.send({ op: "sidebar", select: "p:demo" }); // a running project, the list has the keyboard
  await u.shows("Stop on for a running project, Start off", (x) => on(x, "project.down") === true && on(x, "project.open") === false && on(x, "app.new") === true);
  u.send({ op: "sidebar", select: "r:demo/r1" });
  await u.shows("a running repo: the container shell on", (x) => on(x, "pane.shell") === true);
  u.send({ op: "sidebar" }); // the list takes the keyboard: its entry is what counts
  u.send({ op: "sidebar", select: "p:third" }); // stopped (undeleted above)
  await u.shows("a stopped project: Start on, Stop and the shells off", (x) => on(x, "project.open") === true && on(x, "project.down") === false && on(x, "pane.shell") === false);
  u.send({ op: "sidebar" }); // and back to the pane
}

// --- the overview: every terminal at once (its key), gone again with Esc
await key("Meta+Shift+W");
await u.shows("the overview open", (x) => x.overview === true);
await key("Escape");
await u.shows("the overview closed", (x) => x.overview === false);

// --- the shortcuts: a table. A key another action has is asked about (and that one turned
// off); one the desktop holds is refused; Esc clears.
run("host.settings");
await u.shows("Settings open", (x) => x.asks.includes("settings"));
{
  const kt = async (o: object) => { u.send({ op: "keytable", row: "", ...o }); return u.until("keytable"); };
  const row = (k: any, id: string) => k.rows.find((r: any) => r.id === id);
  const answerModal = async (button: string) => { u.send({ op: "modal", button }); await u.until("modal"); };
  let k = await kt({ row: "host.pane-prev", keys: "Ctrl+Shift+O" });
  if (!/Next pane/.test(k.modal)) fail("a key another action has should be asked about", k);
  await answerModal("Give it");
  k = await kt({});
  if (row(k, "host.pane-prev").custom !== "Ctrl+Shift+O" || row(k, "host.pane-next").enabled !== false) fail("given: the key moves, the other action is off", [row(k, "host.pane-prev"), row(k, "host.pane-next")]);
  k = await kt({ row: "host.pane-next", enabled: true });
  if (!/Previous pane/.test(k.modal)) fail("turning on an action whose key is taken should ask", k);
  await answerModal("Cancel");
  k = await kt({});
  if (row(k, "host.pane-next").enabled !== false) fail("cancelled: it stays off", row(k, "host.pane-next"));
  k = await kt({ row: "host.overview", keys: "Alt+F1" });
  if (!/Plasma/.test(k.modal) || row(k, "host.overview").custom !== "") fail("a key the desktop holds should be refused", k);
  await answerModal("OK");
  k = await kt({ row: "host.pane-prev", keys: "Escape" });
  if (row(k, "host.pane-prev").custom !== "") fail("Esc should clear the key", row(k, "host.pane-prev"));
  k = await kt({ row: "host.consoles", keys: "Ctrl+Alt+K" });
  if (k.modal || row(k, "host.consoles").custom !== "Ctrl+Alt+K") fail("a free key is just taken", k);
  await kt({ accept: true });
}
{
  const sf = join(process.env.HOME!, ".config", "my-claude", "settings.json");
  let g: any = {};
  for (let i = 0; i < 60 && !((g = JSON.parse(readFileSync(sf, "utf8")).gui ?? {}).keys?.["host.consoles"]); i++) await Bun.sleep(100);
  if (JSON.stringify(g.keys?.["host.consoles"]) !== '["Ctrl+Alt+K"]' || !g.keysOff?.includes("host.pane-next") || g.keys?.["host.pane-prev"]) fail("the table saved as keys and keysOff", { keys: g.keys, keysOff: g.keysOff });
  await u.shows("the new key in the menus", (x) => x.actions.includes("host.consoles"));
  const before = dock(await u.list()).visible;
  // (a press before the new menus arrive does nothing, so pressing again is safe)
  for (let i = 0; ; i++) {
    await key("Ctrl+Alt+K");
    if (dock(await u.list()).visible !== before) break;
    if (i > 30) fail("Ctrl+Alt+K should show/hide the consoles now");
    await Bun.sleep(200);
  }
  // (it opened one: gone again for what follows)
  for (const t of (await u.list()).terminals.filter((t: any) => t.tab === "_consoles")) u.send({ op: "send", id: t.id, text: "exit\r" });
  await u.shows("no consoles", (x) => !dock(x) || dock(x).count === 0);
}

// --- renaming in the list (what F2 sends): a display name; emptied, the default again
u.send({ op: "emit", event: { ev: "rename", node: "p:demo", name: "Demo One" } });
await u.shows("the project renamed", (x) => x.nodes.some((n: any) => n.id === "p:demo" && n.label === "Demo One"));
u.send({ op: "emit", event: { ev: "rename", node: "p:demo", name: "" } });
await u.shows("its own name back", (x) => x.nodes.some((n: any) => n.id === "p:demo" && n.label === "demo"));
u.send({ op: "emit", event: { ev: "rename", node: "r:demo/r2", name: "the web one" } });
await u.shows("the peer renamed", (x) => x.nodes.some((n: any) => n.id === "r:demo/r2" && n.label.startsWith("the web one")));
if (record("demo").peers.find((x: any) => x.repo === "r2")?.label !== "the web one") fail("the peer's display name should be in its record", record("demo").peers);
// F2 itself: the entry's name in an editor that takes typing, also while the list is redrawn;
// walking the list, and after a click on the entry (which puts the keyboard in its pane)
u.send({ op: "sidebar" }); u.send({ op: "sidebar", select: "r:demo/r2" });
if ((await key("F2")).focus !== "QLineEdit") fail("F2 in the list should open the entry's name for editing");
await key("Escape");
u.send({ op: "sidebar", select: "r:demo/r1" }); u.send({ op: "emit", event: { ev: "select", node: "r:demo/r1" } });
await u.shows("r1's pane with the keyboard after a click", (x) => x.terminals.find((t: any) => t.node === "r:demo/r1")?.active === true);
for (let i = 0; i < 50 && !/Konsole|Terminal/.test((await key("Shift")).focus); i++) await Bun.sleep(100);
await key("F2"); // (through the driver: it says which entry)
{
  let f = "";
  for (let i = 0; i < 50 && f !== "QLineEdit"; i++) { await Bun.sleep(100); f = (await key("Shift")).focus; }
  if (f !== "QLineEdit") fail("F2 after a click on the entry should open its name for editing", f);
}
u.send({ op: "emit", event: { ev: "rename", node: "p:demo", name: "Redrawn" } }); // the list changes under the editor
for (let i = 0; i < 50 && record("demo").label !== "Redrawn"; i++) await Bun.sleep(100);
await Bun.sleep(500); // and the driver sends the new list
for (const c of "xyz") if ((await key(c)).focus !== "QLineEdit") fail(`typing ${c} should go into the editor`);
await key("Return");
await u.shows("the peer renamed by typing, and the list as it changed meanwhile", (x) => x.nodes.some((n: any) => n.id === "r:demo/r1" && n.label === "xyz") && x.nodes.some((n: any) => n.id === "p:demo" && n.label === "Redrawn"));
u.send({ op: "emit", event: { ev: "rename", node: "p:demo", name: "" } });
u.send({ op: "emit", event: { ev: "rename", node: "r:demo/r1", name: "" } });

// --- settings are settings.json, merged
u.send({ op: "emit", event: { ev: "settings", values: { general: { profile: "host", defaultOrg: "acme", chatName: "", peersCli: "/nonexistent/claude-peers-cli", panesPerWindow: 6, panel: true }, window: { font: "", fontSize: 0, scheme: "", openOnStart: true } } } });
const cfgFile = join(process.env.HOME!, ".config", "my-claude", "settings.json");
// (the file may exist already: wait for the save itself)
for (let i = 0; i < 40 && !(existsSync(cfgFile) && readFileSync(cfgFile, "utf8").includes('"acme"')); i++) await Bun.sleep(100);
const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
if (cfg.clone?.defaultOrg !== "acme" || cfg.profile !== "host" || cfg.peers?.cli !== "/nonexistent/claude-peers-cli" || "chat" in cfg && cfg.chat.name) fail("settings not merged into settings.json", cfg);
// Add repos with an org: the keyboard starts in the picker's search box, to type a repo's name
{
  u.act("project.add", { node: "p:demo" });
  await u.shows("the add-repos dialog", (x) => x.asks.length > 0);
  await u.shows("the repo search box with the keyboard", (x) => x.askFocus === "QLineEdit");
  await u.answer(null);
}
// Enter in the repo search ticks the repo by that name, not the first row that mentions it
u.send({ op: "ask", id: "t-pick", title: "Pick", ok: "Add", schema: { type: "object", properties: { pick: { type: "array", format: "picker",
  columns: ["Repo", "Description"], enum: ["acme-cmake", "acme-ports"], enumRows: [["acme-cmake", "Build tooling used on acme-ports base images"], ["acme-ports", "Ports"]] } } } });
await u.shows("the picker", (x) => x.asks.includes("t-pick"));
u.send({ op: "type", dialog: "t-pick", text: "acme-ports", enter: true });
{
  const t = await u.until("typed");
  if (JSON.stringify(t.values?.pick) !== '["acme-ports"]') fail("Enter should tick acme-ports", t);
}
await u.shows("the picker answered", (x) => !x.asks.includes("t-pick"));

// --- the window closes: everything keeps running; it opens again on the same panes
u.send({ op: "quit" });
if ((await host!.exited) !== 0) fail("window exit code");
for (let i = 0; i < 40 && attached().length; i++) await Bun.sleep(100);
if (attached().length) fail("nothing should stay attached once the window is gone", attached());
for (let i = 0; i < 80 && paneTitles() !== "my-claude-panel,r1,r2"; i++) await Bun.sleep(100);
if (paneTitles() !== "my-claude-panel,r1,r2") fail("the project must outlive the window, back in the grid layout", paneTitles());
startHost();
u = await client();
await u.shows("demo again after a restart", (x) => titles(x) === "r1,r2 ★" && x.tabs.join() === "demo");
u.send({ op: "quit" });
await host!.exited;

// --- a window that keeps its state (in this test's HOME) opens where the user left it: the
// pane zoomed, the consoles' panel up, the keyboard in the console it was in
{
  const { MC_TERM_NO_STATE: _off, ...kept } = process.env;
  startHost(kept);
  u = await client();
  l = await u.shows("demo, keeping state", (x) => titles(x) === "r1,r2 ★" && (!native || x.terminals.filter((t: any) => t.tab !== "_consoles").every((t: any) => t.live)));
  const r2 = l.terminals.find((t: any) => t.title.startsWith("r2"));
  u.send({ op: "focus", id: r2.id });
  u.send({ op: "zoom", id: r2.id, on: true });
  u.send({ op: "run", action: "host.consoles" });
  l = await u.shows("r2 zoomed, a console up with the keyboard", (x) => term(x, r2.id)?.zoomed === true && dock(x)?.visible && x.terminals.some((t: any) => t.tab === "_consoles" && t.active));
  const con = l.terminals.find((t: any) => t.tab === "_consoles");
  await Bun.sleep(2000); // kept 1.5 s after the last change, and at the quit
  u.send({ op: "quit" });
  await host!.exited;
  startHost(kept);
  u = await client();
  await u.shows("as it was: r2 zoomed, the consoles over demo, the keyboard in the console",
    (x) => x.current === "demo" && term(x, r2.id)?.zoomed === true && dock(x)?.visible === true && term(x, con.id)?.active === true, 20000);
  // the focus history came back with it: back is r2, zoomed as it was left
  u.send({ op: "button", button: "back" });
  await u.until("buttoned");
  await u.shows("back after a restart: r2, zoomed", (x) => term(x, r2.id)?.active === true && term(x, r2.id)?.zoomed === true);
  u.send({ op: "send", id: con.id, text: "exit\r" });
  await u.shows("no consoles", (x) => !dock(x) || dock(x).count === 0);
  // A repo dropped on another project moves there once the dialog says yes: the record only, its
  // folder stays where it is; a project dropped on another brings all its repos.
  {
    const cli = (...a: string[]) => sh("bun", [join(root, "src/cli.ts"), ...a]);
    for (const d of ["m1", "m2", "m3"]) mkdirSync(join(tmp, d), { recursive: true });
    cli("new", "mvx"); cli("add", "mvx", join(tmp, "m1")); cli("add", "mvx", join(tmp, "m3"));
    cli("new", "mvy"); cli("add", "mvy", join(tmp, "m2"));
    const has = (x: any, id: string) => x.nodes.some((n: any) => n.id === id);
    await u.shows("mvx and mvy listed", (x) => has(x, "r:mvx/m1") && has(x, "r:mvx/m3") && has(x, "r:mvy/m2"));
    const m1 = record("mvx").peers.find((p: any) => p.repo === "m1");
    u.send({ op: "drop", node: "r:mvx/m1", onto: "p:mvx" });
    await Bun.sleep(400);
    if ((await u.list()).asks.length) fail("a drop onto its own project should ask nothing");
    u.send({ op: "drop", node: "r:mvx/m1", onto: "p:mvy" });
    await u.answer(null);
    if (record("mvx").peers.length !== 2 || record("mvy").peers.length !== 1) fail("a move said no to should change nothing", [record("mvx").peers, record("mvy").peers]);
    u.send({ op: "drop", node: "r:mvx/m1", onto: "p:mvy" });
    await u.answer({});
    await u.shows("m1 under mvy", (x) => has(x, "r:mvy/m1") && !has(x, "r:mvx/m1"));
    const moved = record("mvy").peers.find((p: any) => p.repo === "m1");
    if (moved?.path !== m1.path || moved?.session !== m1.session) fail("m1 should keep its folder and conversation", { was: m1, now: moved });
    // the menu's way back, the project picked in the dialog
    u.act("peer.move", { node: "r:mvy/m1" });
    await u.answer({ to: "mvx" });
    await u.shows("m1 back under mvx", (x) => has(x, "r:mvx/m1") && !has(x, "r:mvy/m1"));
    // a project onto a project: every repo, asked once
    u.send({ op: "drop", node: "p:mvx", onto: "p:mvy" });
    await u.answer({});
    await u.shows("mvx merged into mvy", (x) => has(x, "r:mvy/m1") && has(x, "r:mvy/m3") && !has(x, "r:mvx/m1") && !has(x, "r:mvx/m3"));
    cli("delete", "mvx", "--force"); cli("delete", "mvy", "--force");
    await u.shows("both gone", (x) => !has(x, "p:mvx") && !has(x, "p:mvy"));
  }
  // Ctrl+Shift+G: what the agents hold in the registries, newest first; the one picked opens its
  // registry's page in the browser
  {
    const cfgPath = join(process.env.HOME!, ".config", "my-claude", "settings.json");
    const cfg0 = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
    writeFileSync(cfgPath, JSON.stringify({ ...cfg0, registries: [{ kind: "box", open: "http://{id}.lab:8080/cameras.html", keys: ["Meta+B"] }] }));
    const at = join(root, "projects", ".claims");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "pr--42.json"), JSON.stringify({ kind: "pr", id: "https://github.com/acme/web/pull/42", project: "demo", repo: "r1", title: "Ship it", when: Date.now() - 60000 }));
    writeFileSync(join(at, "box--b7.json"), JSON.stringify({ kind: "box", id: "b7", project: "demo", repo: "r2", when: Date.now() }));
    await key("Shift"); // the window active again after the dialogs before
    await key("Ctrl+Shift+G");
    await u.shows("the registries' list", (x) => x.asks.length > 0);
    await u.answer({ pick: ["box\tb7"] });
    await u.shows("the box's page opened", (x) => x.opened === "http://b7.lab:8080/cameras.html");
    // A registry's own key lists that kind alone: Enter on the first row opens the PR, where the
    // whole list would have the newer box first.
    await key("Meta+P");
    let rl = await u.shows("the PRs' list", (x) => x.asks.length > 0);
    u.send({ op: "type", dialog: rl.asks[0], text: "", enter: true });
    await u.shows("the PR opened", (x) => x.opened === "https://github.com/acme/web/pull/42");
    await u.shows("the PRs' list closed", (x) => !x.asks.includes(rl.asks[0]));
    await u.shows("settings.json's registry in the menu", (x) => x.actions.includes("app.registry:box"));
    await key("Shift"); // the window active again after the dialog
    await key("Meta+B"); // its key, given there
    rl = await u.shows("the boxes' list", (x) => x.asks.length > 0);
    u.send({ op: "type", dialog: rl.asks[0], text: "", enter: true });
    await u.shows("the box's page opened again", (x) => x.opened === "http://b7.lab:8080/cameras.html");
    writeFileSync(cfgPath, JSON.stringify(cfg0));
  }
  // Last: offscreen, a window shown again does not come back active.
  // The show/hide key takes an open dialog away with the window and brings both back; while
  // hidden, a working agent's frames still step (on Wayland it never learns it is back on screen).
  {
    const mark = join(root, "projects", "demo", ".attn", "r2");
    const node = (x: any) => x.nodes.find((n: any) => n.id === "r:demo/r2");
    writeFileSync(mark, "work");
    await u.shows("r2 working", (x) => node(x)?.state === "work");
    u.act("project.add", { node: "p:demo" });
    await u.shows("the add-repos dialog", (x) => x.asks.length > 0 && x.dialogsShown > 0);
    u.send({ op: "toggle" });
    await u.shows("the window and its dialog hidden", (x) => x.shown === false && x.dialogsShown === 0);
    const unseen = new Set<string>();
    for (const t0 = Date.now(); Date.now() - t0 < 1000; await Bun.sleep(40)) unseen.add(node(await u.list())?.icon);
    if (unseen.size < 3) fail("frames should step while the window is hidden", [...unseen]);
    u.send({ op: "toggle" });
    await u.shows("both back", (x) => x.shown === true && x.dialogsShown > 0);
    await u.answer(null);
    rmSync(mark);
  }
  u.send({ op: "quit" });
  await host!.exited;
}
console.log("gui e2e OK");
process.exit(0);
