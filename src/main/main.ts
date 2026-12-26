// The main process: the window, the views, the engines, and the few messages that cross between them.
// It holds no key, opens no network connection and parses nothing a box sent.
import { app, BaseWindow, clipboard, dialog, ipcMain, nativeImage, Notification, powerMonitor, protocol, screen, session, shell as osShell, WebContentsView, type IpcMainEvent, type Session } from 'electron';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import firstConnection from '../../protocol/first-connection.json';
import { addrOf, BOX_COLOURS, signsWith, TMUX_NAME, type Box, type BoxDraft } from '../common/boxes';
import { freeName, safeName } from '../common/landing';
import { CH, COPY_MAX, FILES_LEAST, FILES_MOST, LINK_CAUSES, GRAB_MAX, SAVE_MAX, INPUT_MAX, MOST_AT_ONCE, SETTINGS_DEFAULT, type AskShown, type FirstVisitShown, TABS_MAX, type BoxView, type CheckShown, type ClosingAsked, type FileRow, type KeyFileChosen, type LinkAsked, type MobaImport, type MobaRow, type PasteShown, type ReplaceAsked, type ReplaceManyAsked, type ShellCmd, type ShellState, type TabInfo, type TermMenuShown } from '../common/ipc';
import { look } from '../common/paste';
import { AGAIN_AFTER_MS, mayOpenAgain } from './again';
import { FaultLog } from './faultlog';
import { Boxes, fingerprintOf, pinnable, PINS_KEPT, TABS_REMEMBERED } from './boxes';
import { Engine, type EngineAim, type SignAnswer, type SignRequest } from './engine';
import { Gate } from './gate';
import { asksFor, busy } from './busy';
import { PerformanceObserver } from 'node:perf_hooks';
import type { LandIO } from './land';
import { canWrite as canWriteHere, landCmdOf, openLand, pcLand, warmDrives, type LandAsk } from './land-pc';
import { identifyWith } from './identify';
import { firstVisitWith, type Visited } from './firstvisit';
import { IDENTITY_LINUX, IDENTITY_WINDOWS } from '../common/identity';
import { KeyProc } from './keyproc';
import { isLabPackageNow } from './lab-proof';
import { forgetSessions, readSessions, type MobaHeld } from './moba';
import { Meter, meterLine } from './meter';
import { Pace, PACE_EVERY_MS } from './pace';

// A release build takes no arguments: none of its own, and none of Chromium's (a debugging port, for one).
// The one exception is the lab package, which the test driver must be able to start with a debugger: it says
// --lab, and that is believed only if the package really is a lab package (lab-proof.ts). The question is
// answered here, before the event loop turns once: a release build given --lab, alone or with anything else,
// exits like for any other argument, before Chromium has started anything those arguments asked for.
// Refusing means ending the process there and then. app.exit() is not used for it: asked to exit while Electron
// is still starting, it can wait for a start-up that we do not want to happen (seen on GitHub's runner, where
// a release binary given --lab stayed alive).
const refuse = (): never => process.exit(64);
const LAB = app.isPackaged && process.argv.includes('--lab') && isLabPackageNow(process.resourcesPath, process.execPath);
if (app.isPackaged && process.argv.length > 1 && !LAB) refuse();

// The app's name decides where its own files live (the locked list, in the user's app-data folder).
app.setName('Berth');
// A lab or development run keeps its files apart from a real profile: in the folder it is given, or in a fresh
// one. A release build never reads this.
//
// Fresh has to mean fresh. A folder named after the process alone is not: process numbers come round again,
// on a machine that has been running a while and on every container that starts counting from the beginning,
// and a self-test that lands on the folder an earlier run left behind starts with that run's boxes already in
// its list. Then it fails on a name that is taken, and the fault looks like the app's. The name carries
// something random as well, so each run begins with nothing.
const LAB_RUN = !app.isPackaged || LAB;
const LAB_PROFILE = LAB_RUN ? (process.env['SSHAPP_PROFILE'] ?? (process.env['SSHAPP_SELFTEST'] ? path.join(os.tmpdir(), `berth-lab-${process.pid}-${randomBytes(6).toString('hex')}`) : '')) : '';
if (LAB_PROFILE) app.setPath('userData', path.join(LAB_PROFILE, 'profile'));

const DIST = __dirname;
// The two rows of the shell above the tabs: the nav (34) and the tab strip (36). They are one number here
// and two grid rows in berth.css, and the two must agree: main places every tab's own view with this, so a
// nav added to the window without this changing draws the tabs underneath their own strip.
const BAR = 34 + 36;
const STATUS = 30; // and its status line below them
const ENGINE_NAME = process.platform === 'win32' ? 'sshapp-engine.exe' : 'sshapp-engine';
// Packaged: the engine sits beside the app archive (a program cannot be started from inside it).
const ENGINE_BIN = app.isPackaged ? path.join(process.resourcesPath, 'engine', ENGINE_NAME) : path.join(DIST, 'engine', ENGINE_NAME);
// The record of what the engine should hash to lives in the same folder as the engine it is about, and is
// looked for there rather than at a path of its own. It used to sit in `dist`, which is where the engine is
// when the app runs from the repo and is NOT where it is once the app is packaged: there the engine is in
// `resources\engine` and the record stayed behind in `resources\app\dist`. Two folders, one truth, and a
// patch could update one and not the other. It did, twice: patches `ac` and `ad` never ran on his machine
// at all, and the first restart after them refused to start anything with a message that reads like a
// tampered binary (FAULT-the-engine-berth-runs-is-in-another-folder.md). One folder is the fix, because
// there is then nothing for the two to disagree about.
const ENGINE_HASHES = path.join(path.dirname(ENGINE_BIN), 'engine-hashes.json');
let SELFTEST = ''; // the self-test to run, or '' for none; decided once it is known what kind of build this is

// A fault in main must never open a blocking error box (Electron's default) and must never pass unseen.
// A packaged app has no console, so stderr alone would be nowhere: every failure goes to the local log
// beside the list, each with a short id, and the window says that id wherever it says the failure
// (src/main/faultlog.ts, step 2b's ninth finding).
let theLog: FaultLog | null = null;
const faultLog = (): FaultLog => (theLog ??= new FaultLog({ folder: app.getPath('userData') }));
let faultsWritten = 0;
function faultHappened(what: string, detail: string): void {
  faultsWritten++;
  // This one is written with a blocking call on purpose, and it is the only one: an uncaught fault may be
  // the last thing this process does, and a queued line would go with the process that queued it.
  const id = faultLog().sayNow({ what, detail });
  process.stderr.write(`MAINFAULT ${id} ${what} ${detail}\n`);
  if (SELFTEST) app.exit(70);
}

// Which one-word reasons get an id of their own. A reason a person can act on is an answer, not a fault: a
// name already taken or a file that is not there needs no number to look up. What gets an id is what leaves
// nothing to act on, which is exactly what he would come back to ask about.
const WORTH_AN_ID = new Set(['failed', 'no-answer', 'no-link', 'protocol', 'pc-denied', 'pc-full', 'box-full', 'unsupported']);
// Causes of a link ending that are not failures: he closed it, or the shell he was in ended.
const ENDED_NORMALLY = new Set(['cancelled', 'shell-exited']);
// How many dropped messages are written down before they are counted only. A view that has been taken over
// can send thousands; the first few say what is happening, and a line each would be the flood itself.
const DROPS_LOGGED = 20;
let dropsLogged = 0;
process.on('uncaughtException', (err) => faultHappened('fault', err.stack ?? String(err)));
process.on('unhandledRejection', (reason) => faultHappened('rejection', reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)));

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

// Every file a view may load, by kind and path. Anything else is 404: no path is ever built from a request.
const FILES: Record<'shell' | 'tab' | 'easel' | 'directions', Record<string, [file: string, type: string]>> = {
  // The direction pictures: filled from dist/directions when a lab run asks for them, empty otherwise.
  directions: {},
  // The easel puts pictures of the window together. Lab and development builds only (see below).
  easel: {
    '/index.html': ['lab/index.html', 'text/html; charset=utf-8'],
    '/easel.js': ['lab/easel.js', 'text/javascript; charset=utf-8'],
  },
  // The shell's page, script, stylesheet and typefaces: filled from dist/shell at start.
  shell: {},
  // A tab's page, script, stylesheets and typefaces: filled from dist/tab at start.
  tab: {},
};

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.msyn': 'text/plain; charset=utf-8' };
// A kind's files are listed once, from its own folder inside the app: still no path is ever built from a request.
async function listFiles(kind: 'shell' | 'tab' | 'directions'): Promise<void> {
  const base = path.join(DIST, kind);
  for (const rel of await readdir(base, { recursive: true })) {
    const type = TYPES[path.extname(rel)];
    if (type) FILES[kind][`/${rel.split(path.sep).join('/')}`] = [path.join(kind, rel), type];
  }
}

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

const missing = new Map<string, number>();

// MobaXterm's own syntax definition, read once from the app's own folder and handed to every tab. It is
// data and not code: the words and the patterns are MobaXterm's, exported from his own install, and a word
// he wants added later is a line in this file. The view is never told where it is.
let colourRules = '';
const RULES_FILE = 'tab/syntax/6-keywords-shell.msyn';
async function readRules(): Promise<void> {
  try {
    colourRules = await readFile(path.join(DIST, RULES_FILE), 'utf8');
  } catch {
    colourRules = '';
  }
}

async function serve(request: Request): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return new Response(null, { status: 400 });
  }
  const kind = url.hostname === 'shell' ? 'shell' : /^tab-[0-9]{1,6}$/.test(url.hostname) ? 'tab' : url.hostname === 'easel' && SELFTEST ? 'easel' : url.hostname === 'directions' && SELFTEST === 'direction' ? 'directions' : null;
  const entry = kind && request.method === 'GET' ? FILES[kind][url.pathname] : undefined;
  if (!entry) {
    // A file one of the app's own pages asked for and the app does not hold is a fault of the app, never a
    // quiet gap: it is counted by name. (Found 2026-11-16: a tab's stylesheets were not on its list, and the
    // terminal ran without them with every probe passing.)
    const name = `${kind ?? 'unknown'}${url.pathname}`.slice(0, 120);
    if (missing.size < 200 || missing.has(name)) missing.set(name, (missing.get(name) ?? 0) + 1);
    return new Response(null, { status: 404 });
  }
  const data = await readFile(path.join(DIST, entry[0]));
  // The pictures of file kinds may be kept by the view: there is one a kind and a folder of a hundred files
  // asks for the same few over and over, so asking for each of them again on every draw is a hundred reads of
  // a file that cannot have changed. Everything else is the app's own page and script, which are read fresh.
  const keepable = url.pathname.startsWith('/filetypes/');
  return new Response(new Uint8Array(data), {
    headers: {
      'content-type': entry[1],
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'cache-control': keepable ? 'max-age=86400' : 'no-store',
    },
  });
}

function harden(ses: Session): void {
  ses.protocol.handle('app', serve);
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  // No spell checking, and no dictionary for it: with a language set, Chromium fetches that language's dictionary
  // from Google's servers the first time a text field is used, by a path that webRequest (below) does not see.
  // Found by the lab's network canary on 2026-11-16, the day the first real text field (the password) was built.
  ses.setSpellCheckerEnabled(false);
  if (process.platform !== 'darwin') ses.setSpellCheckerLanguages([]);
  // The app makes no web request at all. Only its own pages load.
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith('app://') }));
}

function viewPrefs(ses: Session, preload: string, throttle: boolean): Electron.WebPreferences {
  return {
    session: ses,
    preload: path.join(DIST, preload),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    webviewTag: false,
    spellcheck: false,
    devTools: false,
    navigateOnDragDrop: false,
    backgroundThrottling: throttle,
  };
}

interface Tab {
  id: number;
  view: WebContentsView;
  engine: Engine;
  // The engines this tab had before this one. The tab's page counts the output it has drawn across every
  // session it has shown; each engine counts only its own. Without these a new session's engine was told
  // counts it had never sent, refused every one, and stopped reading from the box at its 512 KiB limit:
  // a tab that reconnected froze for good (his log, 2026-12-12, after three links went silent).
  past: Engine[];
  begin(cols: number, rows: number): void; // starts the engine, once, at the view's size
  reopen(now: boolean): void; // a new session on the same box and place (a new engine: an engine is one link)
  // A new session signed in with the box's password, for a box whose key is not on it (G1). The password goes
  // to that one engine and nowhere else.
  signInAgain(with_: { password: string; putKeyOn: boolean }): void;
  stopReopen(forGood?: boolean): void;
  againAt: number; // when the new session opens; 0 when none is coming
  cancelled: boolean; // the person stopped the new session: nothing may start one by itself again
  origin: string;
  box: Box | null; // the one box this tab's engine was aimed at; null for the skeleton's tab with no box
  place: string;
  // What he called this tab, and the colour he gave it, when he has given it either. A tab is one box and
  // one place by default, and most are left that way; these are for the two that are not (his, the night of
  // 2026-11-18). The group's edge and its dot keep the box's own colour whatever a tab is called: a tab is
  // his to name, a box is what it is.
  own: string; // empty when the tab goes by its box and place
  ownColour: number; // 0 when it goes by its box's colour
}


// New connections to one box are paced: at most five in any thirty seconds, whatever asks for them (plan B1).
const OPENED_MAX = 5;
const OPENED_WITHIN_MS = 30_000;
const opened = new Map<string, number[]>();
function waitForBox(boxId: string): number {
  const now = Date.now();
  const when = (opened.get(boxId) ?? []).filter((t) => now - t < OPENED_WITHIN_MS);
  opened.set(boxId, when);
  return when.length < OPENED_MAX ? 0 : OPENED_WITHIN_MS - (now - when[when.length - OPENED_MAX]!);
}
function boxOpened(boxId: string): void {
  opened.set(boxId, [...(opened.get(boxId) ?? []), Date.now()]);
}

const tabs = new Map<number, Tab>();
const tabByContents = new Map<number, Tab>();
let nextTabId = 1;
let active = 0;
let win: BaseWindow | null = null;
let shell: WebContentsView | null = null;
let droppedMessages = 0;
const droppedOn = new Map<string, number>(); // which kind of message was dropped, for the self-test to say
// A view that was just closed may have a message on its way (the meter reports twice a second): that one is
// late, not refused, and is counted apart. Nothing from a closed view is ever acted on either way.
const closedViews = new Set<number>();
let lateFromClosed = 0;
function drop(on: string, e?: IpcMainEvent): void {
  if (e && closedViews.has(e.sender.id)) {
    lateFromClosed++;
    return;
  }
  droppedMessages++;
  droppedOn.set(on, (droppedOn.get(on) ?? 0) + 1);
  // A dropped message is a view asking for something it may not have, which is the one thing in this app
  // that is both ordinary and worth a record. The first few are written down with which channel they came
  // on; after that they are counted only, so a flood cannot become the log.
  if (dropsLogged < DROPS_LOGGED) {
    dropsLogged++;
    faultLog().say({ what: 'dropped', detail: `a view asked on ${on} and was refused` });
  }
}
const meter = new Meter();
// A promise broken on his own PC goes to the local log, with its id, like every other fault.
meter.said = (what, detail) => void faultLog().say({ what, detail });
// Why main was late, not only that it was (busy.ts, 2026-12-22): every message from a view is timed by the
// channel it came on, the window's own by what it asked, and every garbage collection is noted. Recording
// only: each handler runs exactly as it did. Done here, before any handler is registered, so none is missed.
{
  const on = ipcMain.on.bind(ipcMain);
  ipcMain.on = ((channel: string, listener: (e: IpcMainEvent, ...args: unknown[]) => void) =>
    on(channel, (e: IpcMainEvent, ...args: unknown[]) => busy.time(`${channel}${channel === CH.shellCmd ? asksFor(args) : ''}`, () => listener(e, ...args)))) as typeof ipcMain.on;
  try {
    new PerformanceObserver((list) => {
      for (const g of list.getEntries()) if (g.duration >= 2) busy.note({ what: 'memory cleanup', at: g.startTime, ms: g.duration });
    }).observe({ entryTypes: ['gc'] });
  } catch {
    // no garbage-collection events on this runtime: the rest still names what it can
  }
  meter.explain = (from, to) => busy.explain(from, to);
}
// What the app measured about itself over this session, written down where he can read it later.
//
// The meter already shouts when a promise is broken: that goes to the log with an id, like any other fault.
// What it never did was say anything when they were kept, so there was no way to look at a week of use and
// see whether the app was getting slower on his own machine. That was owed from the first-install page and
// the console that was to show it is his to decide on, so the numbers go where everything else of the app's
// goes: one line in the log, once, on the way out. Marked as a measurement and not as a fault, because it
// is neither one nor a thing to act on.
//
// It is written sychronously, in the same breath as the tabs and the window's shape, because by the time
// this runs there is no later.
function writeDownTheMeter(): void {
  if (meter.worst.startMs <= 0) return; // nothing ever painted: there is nothing measured to write down
  faultLog().sayNow({ what: 'measured', detail: meterLine(meter.worst, meter.slowest) });
}

const pace = new Pace(os.availableParallelism());
// One look at every tab, twenty times a second: which tabs behind are flooded, and what share each may work.
const lookPace = (): void => {
  if (!pace.look([...tabs.values()].map((t) => ({ id: t.id, behind: t.id !== active, waiting: t.engine.waiting() })))) return;
  for (const t of tabs.values()) sendTo(t.view, CH.tabPace, pace.share);
};
let keys: KeyProc | null = null;
let gate: Gate | null = null;
let listOnDisk = ''; // where the list is kept: main's own, never a view's word for it
let boxes: Boxes | null = null;
let signsRefused = 0;
let copiesRefused = 0; // a tab not in front, or a window not in use, offered text for the clipboard
// The shell page's own open things (its dialogs, its check, its closing question). It is the one reason
// for raising the surface that main cannot see for itself, so the page says it on a channel. Every other
// reason is a piece of state main already holds, and raised() below reads them all.
let shellBusy = false;
let openCheck = ''; // the box whose first-connection check is open in a dialog
const askedAt = new Map<string, string[]>(); // per box: when it was asked who it is
let added: ShellState['added'] = null;
// The one line the status row says, and it may only be set through says() below, which takes its colour
// beside it. It was a plain `done = ...` in forty-one places, none of which said anything about colour, so
// each of them inherited whatever the last one had set: a copy that worked wore the red cross of whatever
// had been refused before it (his, 2026-11-27, with a screenshot of "Copied 8 lines" under a cross). The
// name is deliberate: `done` is gone, so a bare assignment does not compile rather than quietly going out
// in somebody else's colour.
let doneText = '';
let signsPassedOn = 0; // requests main let through to the key process

function tellGate(): void {
  if (!gate) return;
  sendTo(shell, CH.gateState, gate.view());
  // What the window may show depends on the lock as much as on the boxes: before the lock is open the window
  // is told no box at all. So the lock changing is a reason to tell the window the rest of what it holds, and
  // it is done here, where every change to the lock passes, rather than at each place one happens. Without
  // this, the one send that follows the boxes being loaded happens while the lock still says "working", so
  // the window is told nothing, and nothing tells it again: every box saved, none on screen.
  tellShell();
}

function info(t: Tab): TabInfo {
  // The box as it stands now: a box that was edited while its tabs are open says its new name on them.
  const box = t.box ? (boxes?.get(t.box.id) ?? t.box) : null;
  const place = box?.places.find((p) => p.name === t.place);
  // The id of the log line for the failure that ended this link, if one ended it, is main's to add: the
  // engine knows the cause, main is what wrote it down, and the window needs the id to say it.
  const said = doingNow.get(t.id) ?? { doing: 'unknown' as const, finishedMs: 0, unseen: false };
  return { id: t.id, own: t.own, ownColour: t.ownColour, againAt: t.againAt, state: t.engine.state, cause: t.engine.cause, box: box ? { id: box.id, name: box.name, colour: box.colour, place: t.place, addr: addrOf(box), user: box.user, folder: place?.folder ?? box.folder, pinType: box.pin.startsWith('ssh-rsa ') ? 'RSA' : 'ED25519', keepsRunning: place?.tmux === true, pinned: box.pinnedFolders ?? [], been: beenOn.get(box.id) ?? [] } : null, link: endFaults.get(t.id) ? { ...t.engine.link, fault: endFaults.get(t.id)! } : t.engine.link, doing: said.doing, finishedMs: said.finishedMs, unseen: said.unseen };
}

// The morning: there is no question at a start, and since 2026-11-21 there is no question about the tabs
// either, because they simply come back. The app used to open with a card asking which of the last
// session's tabs to open again, and he met it on his first real use: "WHEN I OPEN THE APP I dont want ANY
// PROMPT I WANT TO SEE THIS MY READY BOXES". The card was taken out; the reopening is what he asked for in
// its place, in his own words: "lets make berth on login open all the tabs that were not closed before
// closing it ... just like a browser when you have tabs opened". So they open themselves, signed in, in the
// order they were in, with the one he was looking at in front, and nothing is asked.

// What is open now, written down so the morning can offer it. It is saved as tabs come and go, at most once
// every few seconds, because every save writes the whole locked list and its backup; the one on the way out
// is written straight away, because there is no later.
// What was open when it closed, opened again. It runs once, the moment the locked list is open and the boxes
// are known, because a tab cannot be opened on a box that has not been read yet. Each one is opened the way a
// press on its place opens it, so it signs in by itself: that is what he asked for, a browser's own
// behaviour. A box that has gone since, or a place renamed, simply does not open; openTab refuses it and the
// rest still come back. The list written down is left alone here, so a start that opens nothing does not
// erase what was there: it is rewritten by the tabs themselves as they open.
let cameBack = false;
// A window that is closing is seen to close. It used to vanish between one frame and the next, which reads
// as a crash rather than as an app closing (his, 2026-11-21). Nothing is waited on that matters: what is
// written down on the way out is written before the first step of this, and a window the system is closing
// itself (Alt+F4, the taskbar, a shutdown) never comes through here at all.
// Why the window was shown: because its first screen had painted, because the page had loaded and the
// renderer had not reported a frame (which is every run without a graphics renderer, the lab's included),
// or because the ceiling was reached and a bare window beats no window. 'late' means the app showed him an
// empty frame, which is the thing this is here to stop.
let shownBecause: 'painted' | 'loaded' | 'late' | 'never' = 'never';
// Whether the window handed the keyboard to the surface inside it when it showed it. Whether Windows then
// honours it is a thing only Windows can answer; that the app asks for it at all is answerable here.
let handedKeyboardOnShow = false;

const FADE_MS = 130;
let fading = false;
function fadeOutAndClose(): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  // A window only fades on a close that is going to happen. Asking first and fading first cannot both be
  // true: the question is asked on a window that has already gone to nothing, so a close he then calls off
  // leaves the app running, in the taskbar, and invisible for the rest of its life, with no way back to it
  // (his, 2026-11-22: "clicking the X hangs the app in taskbar ... I cant even bring it to focus again").
  // So when there is something to lose, this hands the close to the window and the fade waits for his
  // answer.
  if (!closingForReal) {
    const would = whatWouldEnd();
    if (would.live.length > 0 || would.moving.length > 0) {
      w.close();
      return;
    }
  }
  if (fading) return;
  fading = true;
  const began = Date.now();
  const step = (): void => {
    if (!win || win.isDestroyed()) return;
    const part = Math.min(1, (Date.now() - began) / FADE_MS);
    win.setOpacity(1 - part);
    if (part >= 1) win.close();
    else setTimeout(step, 16).unref();
  };
  step();
}

// Back to a window he can see, from however far the fade had gone.
function undoFade(): void {
  fading = false;
  if (win && !win.isDestroyed() && win.getOpacity() !== 1) win.setOpacity(1);
}

// Whether this window is the one he is driving right now.
//
// Everything that may only happen at a person's own hand asks this: the clipboard, saving to a file,
// opening a link, pasting, the window's own keys, and whether a finished command is worth a notification.
// All of them used to ask the window itself, and a window whose keyboard sits inside one of its views
// answers that it is not focused: the view is. So a copy made by selecting text in the terminal was
// refused and counted, in silence, and he went back to pressing keys for it (his, 2026-11-22: "it never
// copies"). The question is the same for the window and for any of its own surfaces.
function inUse(): boolean {
  if (!win || win.isDestroyed()) return false;
  if (win.isFocused()) return true;
  if (shell && !shell.webContents.isDestroyed() && shell.webContents.isFocused()) return true;
  for (const t of tabs.values()) if (!t.view.webContents.isDestroyed() && t.view.webContents.isFocused()) return true;
  return false;
}

// ---- Where the window was, and how big ----
// Kept in a plain file of its own, not in the locked list, because the window exists before the password is
// typed and the list cannot be read yet. A window's size and place say nothing about him, his boxes or his
// keys, so nothing here needs the lock. He met this as a window that opened small on every start and had to
// be maximized by hand every time (2026-11-21).
interface WindowShape { x: number; y: number; w: number; h: number; max: boolean }
let shapeFile = '';
let shapeSoon: ReturnType<typeof setTimeout> | null = null;

// Held here once it has been read, so nothing on main ever waits on a file for it: the read happens once,
// before the window is made, and every later answer comes from memory.
let shapeNow: WindowShape | null = null;

async function readShape(): Promise<WindowShape | null> {
  try {
    const raw = JSON.parse(await readFile(shapeFile, 'utf8')) as Partial<WindowShape>;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 20000;
    if (!ok(raw.x) || !ok(raw.y) || !ok(raw.w) || !ok(raw.h)) return null;
    if (raw.w < 800 || raw.h < 500) return null;
    shapeNow = { x: Math.round(raw.x), y: Math.round(raw.y), w: Math.round(raw.w), h: Math.round(raw.h), max: raw.max === true };
    return shapeNow;
  } catch {
    return null;
  }
}

// Written a moment after it stops changing, so dragging a window does not write a file on every frame.
function rememberShape(now = false): void {
  if (!win || shapeFile === '') return;
  const w = win;
  const write = (): void => {
    if (w.isDestroyed()) return;
    const b = w.isMaximized() ? w.getNormalBounds() : w.getBounds();
    const shape: WindowShape = { x: b.x, y: b.y, w: b.width, h: b.height, max: w.isMaximized() };
    shapeNow = shape;
    // Written without waiting: where the window was is the least of what matters, and nothing on main may
    // block on a file (the gate's own rule). The window's shape is written as it changes rather than only
    // on the way out, so the one that lands is never far behind.
    void writeFile(shapeFile, JSON.stringify(shape)).catch(() => undefined);
  };
  if (now) {
    if (shapeSoon) clearTimeout(shapeSoon);
    shapeSoon = null;
    write();
    return;
  }
  if (shapeSoon) return;
  shapeSoon = setTimeout(() => {
    shapeSoon = null;
    write();
  }, 600);
}

function openWhatWasOpen(): void {
  if (cameBack || !boxes) return;
  cameBack = true;
  const want = boxes.lastTabs;
  if (want.length === 0) return;
  let front = 0;
  for (const one of want) {
    const t = openTab(one.box, one.place, one.own ?? '', one.ownColour ?? 0);
    if (t && typeof one.size === 'number' && one.size >= 0.5 && one.size <= 3) paneSizeOf.set(t.id, one.size);
    if (t && typeof one.folder === 'string' && one.folder !== '') folderOf.set(t.id, one.folder);
    if (t && one.front === true) front = t.id;
  }
  // The one he was looking at. Without it the last tab opened would be the one in front, which is the one he
  // happened to open first in the session before, not the one he left on screen.
  if (front !== 0) goToTab(front);
}

// The size he set one tab's file list to, by tab id. It is his doing and not a setting, so it travels with
// the tab: written down with it, and sent back to the view when that tab comes back (2026-11-21, his).
const paneSizeOf = new Map<number, number>();
// The folder each tab's list is standing in. Main did the listing, so this is not a path the page is
// trusted for: it is the one main itself answered with. It travels with the tab, like the list's size.
const folderOf = new Map<number, string>();

let lastTabsAt = 0;
let lastTabsSoon: ReturnType<typeof setTimeout> | null = null;
// What the open tabs are, as they are written down. Built in one place: it used to be written out twice,
// once for the write that happens at once and once for the one that waits, and a field added to the first
// was missing from the second, which is the only one that runs most of the time (2026-11-21, the pane size
// he set never came back).
function tabsAsWritten(): { box: string; place: string; own: string; ownColour: number; size?: number; folder?: string; front?: true }[] {
  return [...tabs.values()].filter((t) => t.box).map((t) => {
    const size = paneSizeOf.get(t.id);
    const folder = folderOf.get(t.id);
    return { box: t.box!.id, place: t.place, own: t.own, ownColour: t.ownColour, ...(typeof size === 'number' ? { size } : {}), ...(typeof folder === 'string' && folder !== '' ? { folder } : {}), ...(t.id === active ? { front: true as const } : {}) };
  });
}

function rememberTabs(now = false): void {
  if (!gate?.unlocked || !boxes) return;
  const open = tabsAsWritten();
  if (now) {
    if (lastTabsSoon) clearTimeout(lastTabsSoon);
    lastTabsSoon = null;
    void boxes.setLastTabs(open);
    lastTabsAt = Date.now();
    return;
  }
  if (lastTabsSoon) return;
  const wait = Math.max(0, 4000 - (Date.now() - lastTabsAt));
  lastTabsSoon = setTimeout(() => {
    lastTabsSoon = null;
    lastTabsAt = Date.now();
    if (gate?.unlocked && boxes) void boxes.setLastTabs(tabsAsWritten());
  }, wait);
  lastTabsSoon.unref();
}

// What each tab's terminal is doing, as that tab reads its own box's prompt, and what it has to say about it:
// something finished while it was behind, or it printed while nobody was looking. The words on the tab and in
// any notification are main's own; what a view sends is one of three states and a number of milliseconds
// (plan B2.7). A view that lies about it gains a wrong mark on its own tab.
const doingNow = new Map<number, { doing: 'unknown' | 'idle' | 'running'; finishedMs: number; unseen: boolean }>();
// How long a command must have taken for it to be worth a notification. Something that took a moment is not
// news; what he asked for is to be told when a long job in a tab behind has ended.
const WORTH_TELLING_MS = 20_000;
// The longest a command can be said to have taken: a day. A view that says a year is not believed.
const LONGEST_MS = 24 * 60 * 60 * 1000;

// Per tab: the id of the log line for the failure that ended its link. One line per ending, not one per
// time the window is told about it, and it goes when the tab opens again.
const endFaults = new Map<number, string>();
// A link that ended badly is written down once, here, where every change to a link passes.
function linkEnded(t: Tab): void {
  const link = t.engine.link;
  if (link.phase !== 'ended' || link.cause === '' || ENDED_NORMALLY.has(link.cause)) {
    if (link.phase !== 'ended') endFaults.delete(t.id);
    return;
  }
  if (endFaults.has(t.id)) return;
  endFaults.set(
    t.id,
    faultLog().say({
      what: 'link',
      // The cause and the phase are the app's own words, from its own lists. What the SSH library wrote is
      // not: its text carries the addresses of both ends, and this file must name no box (the window still
      // shows that text, escaped, where a person is looking at the tab).
      detail: `ended in ${link.endedIn || 'an unknown phase'}: ${link.cause}`,
      tab: t.id,
      ...(t.box ? { box: t.box.id } : {}),
    }),
  );
}

function boxView(b: Box): BoxView {
  return { id: b.id, name: b.name, colour: b.colour, host: b.host, port: b.port, user: b.user, folder: b.folder, places: b.places.map((p) => (p.tmux === true ? { name: p.name, folder: p.folder, tmux: true } : { name: p.name, folder: p.folder })), pinned: b.pin !== '', pinFingerprint: b.pinFingerprint, pinType: b.pin.startsWith('ssh-rsa ') ? 'RSA' : b.pin === '' ? '' : 'ED25519', pinnedAt: b.pinnedAt };
}

function checkShown(): CheckShown | null {
  const box = openCheck ? boxes?.get(openCheck) : undefined;
  if (!boxes || !box) return null;
  return { ...boxes.check(box.id), name: box.name, addr: addrOf(box), block: boxes.block(box.id), askedAt: askedAt.get(box.id) ?? [] };
}

function shellState(): ShellState {
  return { tabs: [...tabs.values()].map(info), active, doneAt, doneBad, ready: !!boxes?.loaded, boxes: boxes?.loaded ? boxes.list.map(boxView) : [], boxesFault: boxes?.fault ? `${boxes.fault}${boxes.faultId ? ` (fault ${boxes.faultId})` : ''}` : '', check: boxes?.loaded ? checkShown() : null, added, done: doneText, paste: waitingPaste?.shown ?? null, termMenu, link: waitingLink, maximized: win?.isMaximized() ?? false, closing: closingAsked, keyFile: keyFile?.shown ?? null, replacing: replaceAsked, replacingMany: replaceManyAsked, settings: boxes?.settings ?? { ...SETTINGS_DEFAULT }, settingsOpen, downloadsNow: downloadsInto(), firstVisit: firstVisitShown, ask: askNow(), askFront: askUp(), land: landAsk?.shown() ?? null, moba: mobaShown() };
}

// ---- An address a box printed (plan B2.7) ----
// A box can print whatever it likes, so nothing it prints opens by itself: the terminal's own opening is off,
// a link hidden behind other words is refused before the terminal sees it, and a plain click does nothing. A
// Ctrl+click asks here, and the whole address is shown on the window's own surface before anything opens.
let waitingLink: LinkAsked | null = null;
let linksRefused = 0;
// Closing the window with sessions open asks first, and nothing is ended until the answer comes back
// (BUILD-RULES 2.20). While this holds the question, the window's own close has been refused once.
let closingAsked: ClosingAsked | null = null;

// A key file chosen for the box being added (plan O1). Its bytes live here and nowhere else: no view is ever
// told them, and they are wiped as soon as the box is made or the file is put aside. What a view learns is the
// file's name, the public half of the key inside it, and what is in the way.
let keyFile: { shown: KeyFileChosen; bytes: Buffer; passphrase: Buffer } | null = null;

function dropKeyFile(): void {
  if (!keyFile) return;
  keyFile.bytes.fill(0);
  keyFile.passphrase.fill(0);
  keyFile = null;
}

// ---- His MobaXterm sessions, read so his boxes are not typed in one by one ----
// The file he picks, its key files and their bytes live here alone. What the window gets is `mobaShown()`:
// names, who each would sign in as, and what Berth found for its key. No path of his ever crosses.
let moba: MobaHeld | null = null;
let mobaReading = false;
let mobaAdding = false;
let mobaFault = '';
let mobaDone = '';
let mobaPassphrase = Buffer.alloc(0);

function dropMoba(): void {
  const wasShown = moba !== null || mobaFault !== '';
  forgetSessions(moba);
  moba = null;
  mobaReading = false;
  mobaAdding = false;
  mobaFault = '';
  mobaDone = '';
  mobaPassphrase.fill(0);
  mobaPassphrase = Buffer.alloc(0);
  // The tabs have the window back if nothing else is standing on the surface, which stack() works out.
  if (wasShown) stack();
}

function mobaShown(): MobaImport | null {
  if (!moba && mobaFault === '') return null;
  const here = boxes?.loaded ? boxes.list : [];
  const rows: MobaRow[] = (moba?.rows ?? []).map((r, n) => ({
    n,
    name: r.s.name,
    folder: r.s.folder,
    who: `${r.s.user === '' ? '' : `${r.s.user}@`}${r.s.host}${r.s.port === '22' ? '' : `:${r.s.port}`}`,
    key: r.opened ? 'ready' : r.locked ? 'locked' : 'none',
    known: r.known !== null,
    already: here.some((b) => b.host === r.s.host && b.port === Number(r.s.port) && b.user === r.s.user),
  }));
  return { file: moba?.name ?? '', rows, reading: mobaReading, adding: mobaAdding, fault: mobaFault, done: mobaDone };
}

// Read one of his MobaXterm files and hold what it says. The lab reaches this the same way the window does,
// because the chooser itself is the system's and cannot be driven.
async function chooseMobaFile(file: string): Promise<void> {
  dropMoba();
  const held = await readSessions(file);
  if (held.fault !== '') {
    mobaFault = held.fault;
    stack();
    tellShell();
    return;
  }
  moba = held;
  // The list is a question, and a question is drawn on the shell's own surface, which sits under the tab
  // views until it is raised. Without this it opened behind the terminal: the window looked dead, with
  // nothing to press and no way back (2026-11-21, his: "everything got muted").
  stack();
  tellShell();
  await openMobaKeys();
}

// Open every key that has not opened yet, with whatever passphrase has been given. A key that wants one and
// has not been given the right one is marked locked rather than dropped: the box can still come across.
async function openMobaKeys(): Promise<void> {
  const held = moba;
  if (!held || !keys) return;
  mobaReading = true;
  tellShell();
  for (const r of held.rows) {
    if (r.opened || !r.bytes) continue;
    const answer = await keys.request('tryKeyFile', { file: r.bytes.toString('base64'), passphrase: mobaPassphrase.toString('base64') });
    if (moba !== held) return; // put aside, or another file chosen, while this was asked
    if (answer.ok && typeof answer['publicKey'] === 'string' && answer['publicKey'] !== '') {
      r.opened = true;
      r.locked = false;
      r.pass.fill(0);
      r.pass = Buffer.from(mobaPassphrase);
    } else {
      r.opened = false;
      r.locked = /passphrase/i.test(String(answer.error ?? ''));
    }
  }
  mobaReading = false;
  tellShell();
}

// Add the ticked rows, one after another, each the way a box added by hand is added: its key is brought in
// where one opened, and made where none did, which is the same two paths plan O1 already holds.
async function addMobaRows(pick: number[]): Promise<void> {
  const held = moba;
  const b = boxes;
  if (!held || !b || mobaAdding) return;
  mobaAdding = true;
  mobaDone = '';
  tellShell();
  let landed = 0;
  const refused: string[] = [];
  for (const n of pick) {
    const r = held.rows[n];
    if (!r) continue;
    const taken = b.list.map((x) => x.name);
    let name = r.s.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
    if (name === '') name = r.s.host;
    // A name he already uses is not written over and not refused: it comes in beside the other one, named
    // so he can tell them apart, and he renames it himself if he would rather.
    if (taken.includes(name)) {
      let n2 = 2;
      while (taken.includes(`${name} ${n2}`) && n2 < 50) n2 += 1;
      name = `${name} ${n2}`.slice(0, 40);
    }
    // A colour is required of every box, and these arrive with none of their own: MobaXterm's icon number is
    // its own picture set and not a colour at all. They are spread across Berth's colours in the order they
    // come, so eight boxes added at once are eight colours and not one wall of the same.
    const colour = ((b.list.length + landed) % BOX_COLOURS) + 1;
    const draft: BoxDraft = { name, colour, host: r.s.host, port: r.s.port, user: r.s.user, folder: '', places: [] };
    const withKey = r.opened && r.bytes ? { file: r.bytes, passphrase: r.pass } : undefined;
    const answer = await b.add(draft, withKey, r.known ? { line: r.known.line, fingerprint: r.known.fingerprint } : undefined);
    if (moba !== held) return;
    if (answer.ok) landed += 1;
    else refused.push(`${name}: ${answer.error}`);
  }
  mobaAdding = false;
  mobaDone = refused.length === 0 ? `${landed} ${landed === 1 ? 'box' : 'boxes'} came across` : `${landed} came across, ${refused.length} not: ${refused[0]}`.slice(0, 200);
  if (landed > 0) says(mobaDone);
  tellShell();
}

// A key file is chosen. Main reads it and holds the bytes; the lab reaches this the same way the window does,
// because the chooser itself is the system's and cannot be driven.
async function chooseKeyFile(file: string): Promise<void> {
  const blank = { name: path.basename(file), publicKey: '', keyType: '', fingerprint: '', needsPassphrase: false, wrongPassphrase: false };
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (err) {
    dropKeyFile();
    keyFile = { shown: { ...blank, fault: `That file could not be read: ${String(err)}`.slice(0, 120) }, bytes: Buffer.alloc(0), passphrase: Buffer.alloc(0) };
    tellShell();
    return;
  }
  dropKeyFile();
  keyFile = { shown: { ...blank, fault: '' }, bytes, passphrase: Buffer.alloc(0) };
  tellShell();
  await tryKeyFile();
}

// Read the chosen file again through the key process, with whatever passphrase has been given, and say what it
// holds. Nothing is kept by that: it is the same parse the add will do, done early so the person finds out here.
async function tryKeyFile(): Promise<void> {
  const k = keyFile;
  if (!k || !keys) return;
  const r = await keys.request('tryKeyFile', { file: k.bytes.toString('base64'), passphrase: k.passphrase.toString('base64') });
  if (keyFile !== k) return; // put aside, or another file chosen, while this was asked
  const line = r['publicKey'];
  const kind = r['keyType'];
  if (r.ok && typeof line === 'string' && typeof kind === 'string') {
    k.shown = { ...k.shown, publicKey: line, keyType: kind, fingerprint: fingerprintOf(line), needsPassphrase: false, wrongPassphrase: false, fault: '' };
  } else {
    const code = String(r.error ?? '');
    k.shown = {
      ...k.shown,
      publicKey: '',
      keyType: '',
      fingerprint: '',
      needsPassphrase: code === 'needs-passphrase' || code === 'wrong-passphrase',
      wrongPassphrase: code === 'wrong-passphrase',
      fault: keyFileFault(code),
    };
  }
  tellShell();
}

// Each refusal of a key file in the words the person needs, and nothing else.
function keyFileFault(code: string): string {
  switch (code) {
    case 'needs-passphrase':
    case 'wrong-passphrase':
      return '';
    case 'not-a-key':
      return 'That file is not a private key.';
    case 'key-kind':
      return 'That is a kind of key Berth will not sign with.';
    case 'key-too-small':
      return 'That RSA key is smaller than 2048 bits.';
    default:
      return 'That key file could not be read.';
  }
}
let closingForReal = false;

// What closing would really cost him: files in the middle of moving, sessions that would really end, the
// places that keep running and will still be there, and the tabs with nothing in them at all.
//
// This used to count every tab that was connected, full stop. With seven tabs open it asked every single
// time, and a question he gets every time is one he learns to click through, and then he clicks through
// the one that mattered. Two things it had wrong (his, 2026-11-27, agreeing it should be about what is at
// stake): a place that keeps running loses nothing by closing, which is the whole reason it is in tmux and
// not in a plain shell; and a transfer in flight, which is the one thing closing really destroys, was
// never named at all. It was only ever caught because a transferring tab is also a connected tab.
function whatWouldEnd(): ClosingAsked {
  const live: ClosingAsked['live'] = [];
  const moving: ClosingAsked['moving'] = [];
  let idle = 0;
  let keeps = 0;
  for (const t of tabs.values()) {
    const i = info(t);
    const onItsWay = [...coming.entries()].filter(([k]) => k.startsWith(`${t.id}:`));
    const goingOut = [...sendingNow.entries()].filter(([k]) => k.startsWith(`${t.id}:`));
    for (const [, c] of onItsWay) moving.push({ id: t.id, box: i.box?.name ?? 'a box', what: `Downloading ${c.name}` });
    // The name it is landing under on the box, not the path it came from on his PC: a window is never
    // handed a name from this machine (B2.7), and the box's own name is the one he is watching anyway.
    for (const [, c] of goingOut) moving.push({ id: t.id, box: i.box?.name ?? 'a box', what: `Sending ${c.name}` });
    const signedIn = i.box !== null && ['connecting', 'key-exchange', 'signing-in', 'up'].includes(i.link.phase);
    if (!signedIn) {
      idle++;
      continue;
    }
    // A place that keeps running is not a loss. Its work is on the box, in tmux, and it is there when he
    // opens it again; saying it would end would be saying something untrue to get a question answered.
    if (i.box?.keepsRunning === true) {
      keeps++;
      continue;
    }
    live.push({ id: t.id, box: i.box!.name, place: t.place, words: i.link.phase === 'up' ? (i.state === 'not-answering' ? 'not answering' : 'connected') : i.link.phase === 'signing-in' ? 'signing in' : 'connecting' });
  }
  return { live, idle, moving, keeps };
}

let lastOpened = ''; // the last address handed to Windows, for the lab
const windowAsked: string[] = []; // what the window's own three buttons have asked of the window, for the lab
let opensAsked = 0;

function linkAsked(tab: Tab, url: string): void {
  if (tab.id !== active || raised() || !inUse() || !tab.box || waitingLink || url.length > 2048) {
    linksRefused++;
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    linksRefused++;
    return;
  }
  // Only the two schemes a browser takes. Anything else a box prints is not an address to open.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    linksRefused++;
    return;
  }
  waitingLink = { tab: tab.id, box: tab.box.name, place: tab.place, url: parsed.href, host: parsed.host, scheme: parsed.protocol.replace(':', '') };
  stack();
  tellShell();
}

function closeLink(open: boolean): void {
  const asked = waitingLink;
  waitingLink = null;
  stack();
  if (asked && open) {
    opensAsked++;
    lastOpened = asked.url;
    says('');
    // The app opens nothing itself: the address is handed to Windows, which opens it where the person's
    // own browser is. Nothing of Berth goes with it. Whether Windows really did it is Windows' answer, and
    // it is said: "Opened" over a browser that never came is the silence this app is built not to have.
    const host = asked.host;
    void osShell.openExternal(asked.url).then(
      () => undefined,
      (err: unknown) => {
        says(`${host} not opened: ${err instanceof Error ? err.message : String(err)}`, true);
        tellShell();
      },
    );
  } else if (asked) says('The address was not opened', true);
  tellShell();
}

// ---- Paste (plan B2.7, B3) ----
// The clipboard is read here, and only for a paste a person made themselves: a paste key main saw before the
// page did, or a paste from the menu of a right-click main saw. A view cannot ask for it, and a box cannot
// make one happen. What is read is taken apart (common/paste.ts), and a paste of more than one line is shown
// on the shell before anything is sent, because a line ending in it would run as a command on arrival.
let waitingPaste: { shown: PasteShown; text: string } | null = null;
let pastesRefused = 0; // a paste asked for where it is not the person's own: counted, never acted on
const protectedPaste = new Map<number, boolean>(); // per tab: its box asked to be told where a paste begins
const pasteAgainAfterMs = 150;
let lastPasteAt = 0;

// Only the tab in front, in a window in use, with nothing of the shell's over it, and not twice in a moment.
function mayPaste(tab: Tab): boolean {
  return tab.id === active && !raised() && inUse() && !!tab.box && tabs.get(tab.id) === tab;
}

async function pasteInto(tab: Tab, how: string): Promise<void> {
  if (!mayPaste(tab) || Date.now() - lastPasteAt < pasteAgainAfterMs) {
    pastesRefused++;
    return;
  }
  lastPasteAt = Date.now();
  const seen = look(await clipboard.readText());
  // Reading the clipboard is awaited, so everything that made this paste the person's own is asked again.
  if (!mayPaste(tab)) {
    pastesRefused++;
    return;
  }
  if (seen.text === '') {
    says('Nothing to paste', true);
    tellShell();
    return;
  }
  if (seen.oneLine && seen.odd.length === 0 && !seen.cut) {
    sendTo(tab.view, CH.tabPaste, seen.text);
    says('');
    tellShell();
    return;
  }
  // A paste that would run on arrival, onto a prompt that already has something on it. The first line of
  // what he pastes does not start a command there: it joins the half-written one and the two run together
  // as something he never wrote. On his boxes that is a wrong command on a live server, so it is refused
  // and said, rather than shown and confirmed: the preview cannot see the prompt, and a question he answers
  // Yes to is not a guard (his own idea, taken up 2026-11-22).
  //
  // Only a paste with a line ending in it, and only at a prompt. A single line joining what he has typed is
  // the everyday thing: `cd ` and then the path. That still goes, as it does in MobaXterm.
  // Only a paste that carries a line ending. What reaches this point is also a single line holding
  // something he cannot see, and that joining a half-written command is harmless and ordinary: it is the
  // path he just copied, going on the end of the `cd ` he typed.
  if (!seen.oneLine && typedAtPrompt.get(tab.id) === true && doingNow.get(tab.id)?.doing !== 'running') {
    pastesRefused++;
    // Short, and still says which box and why. The sentence it replaced told him what the paste would have
    // done and what to do about it, which he read as a story (2026-11-26). The box is named because a
    // refusal is the one message he has to act on and there can be seven tabs open.
    says(`Not pasted into ${tab.box!.name}: prompt not empty`, true);
    tellShell();
    return;
  }
  // More than one line, or something in it a person cannot see: it is shown first, never sent on a key.
  waitingPaste = {
    text: seen.text,
    shown: { tab: tab.id, box: tab.box!.name, place: tab.place, lines: seen.lines.slice(0, 400), endsWithLineEnding: seen.endsWithLineEnding, odd: seen.odd.slice(0, 200), cut: seen.cut, controlsRemoved: seen.controlsRemoved, protectedPaste: protectedPaste.get(tab.id) === true },
  };
  stack();
  tellShell();
  void how;
}

// ---- The terminal's menu (plan B2.7, B3) ----
// It exists for one reason: one of its lines pastes, and a paste is main's alone. So the menu is drawn on the
// window's own surface, as the paste preview and the link question are, and the press on each line is one main
// sees itself. Nothing here trusts the view for more than what the press landed on and what the terminal has.
interface RightClick { x: number; y: number; at: number; answered: boolean }
// How long main waits for the view to say what the right press landed on before it does the thing a right
// press does by default, which is paste. This was 120ms, and a view that was busy, drawing a long listing
// or answering a copy, could take longer than that to answer: its "open the menu" then arrived too late to
// be taken, and the clipboard had already gone into his shell. A menu press turning into a paste into a
// live box is the worst thing in this app's keyboard, and 120ms was buying nothing for it. 400ms is still
// instant to a hand and is past anything a view does between a press and its answer.
const RIGHT_CLICK_WAIT_MS = 400;
// The lab holding a right press back before the view is even told about it, which is the whole of what a
// busy view does to this: the answer then lands this much later than the press. There is no other way to
// make a view answer late on purpose, and without one the budget could only be argued for.
let labHoldsRightClick = 0;
// What the view last said a right press landed on, and whether that answer was taken. For the lab only:
// without it a menu that did not open is indistinguishable from a view that said there was nothing there.
let lastRightClick = '';
// Who shut the terminal's menu, and when. For the lab. The menu was opening and being gone again inside
// three seconds with nothing saying what took it, and three guesses in a row were wrong.
let menuShutBy = '';
// How recently main must have seen the press itself for a menu to count as belonging to it (review finding 9).
// A context-menu is raised by the view, so a view that has been taken over can ask for one with no press
// behind it. An input event is the other way round: the browser process hands it to the view, so main saw it
// before the view did and no page can make one up. A menu with no such press behind it is counted and dropped.
const RIGHT_PRESS_GOOD_FOR_MS = 1000;
const rightClicks = new Map<number, RightClick>();
const rightPresses = new Map<number, number>(); // when main itself last handed a right press to a tab's view
let termMenu: TermMenuShown | null = null;
let rightClicksRefused = 0; // an answer that belonged to no press main saw: counted, never acted on
let rightClicksSeen = 0; // right presses main itself saw on a tab's view, wherever in it they landed
let rightClicksUnpressed = 0; // menus the view asked for with no press of main's own behind them

function openTermMenu(tab: Tab, at: RightClick, selection: boolean, held: boolean, block: boolean): void {
  if (tab.id !== active || raised() || !inUse() || !tab.box) {
    rightClicksRefused++;
    return;
  }
  termMenu = { tab: tab.id, box: tab.box.name, x: at.x, y: at.y, selection, held, block };
  stack();
  tellShell();
}

// However the menu goes: by a line, by Escape, by a press outside it. The tab it was about is given back, so
// the one line that pastes can be acted on with the surface already down, which is what mayPaste asks for.
function closeTermMenu(why: string): Tab | null {
  if (termMenu) menuShutBy = why;
  const was = termMenu;
  termMenu = null;
  if (!was) return null;
  stack();
  return tabs.get(was.tab) ?? null;
}

function closePaste(send: boolean): void {
  const waiting = waitingPaste;
  waitingPaste = null;
  stack();
  if (waiting && send) {
    const tab = tabs.get(waiting.shown.tab);
    if (tab && tab.box) {
      sendTo(tab.view, CH.tabPaste, waiting.text);
      says('');
    }
  } else if (waiting) says('The paste was not sent', true);
  tellShell();
}

// The shell is above the tabs while one of its menus or dialogs is open, so nothing a tab draws can cover them
// and no click reaches a tab meanwhile; otherwise the tab in front is above the shell's empty middle.
// What this last stacked as, so the keyboard is moved when something comes over the tabs or goes away and
// at no other time. stack() is called for every tab switch and for a good deal else; taking the keyboard on
// each of those would be moving it when nothing a person can see has changed.
let stackedOver: boolean | null = null;

// Whether the shell's surface belongs above the tab views. Every reason to raise it is a piece of state
// somewhere in this file, and this is the only place they are read together.
//
// It is a question, not a flag. It was a flag until 2026-12-19, written in seventeen places, and each place
// wrote the whole answer: a close function that nulled its own reason wrote `overlay = false` and lowered a
// surface five other reasons might still need. He met it as a dead window, his: "all the tabs got muted and
// the cursor no longer moving them". Cancelling the password dialog lowered a surface the settings screen was
// standing on. Link, paste, the terminal menu and the first-visit screen each had the same hole waiting.
//
// Derived, there is nothing to forget: a reason that is still true keeps the surface up on its own, and a
// new reason joins this list rather than every close function in the file.
// H1 (2026-12-22, his: Trust blocked every other tab, and he wanted another box's tab to check the fingerprint).
// A box's Trust and its sign-in live in that box's tab, not over the window: in front, they are the window's
// surface over a tab area with no tab view shown; picking any other tab puts them away and leaves an entry on
// the strip (or a mark on the tab they belong to) that brings them back. One question at a time, as before.
let askFront = false;
let askKey = '';
function askNow(): AskShown | null {
  if (openCheck !== '') {
    const b = boxes?.get(openCheck);
    return b ? { box: b.id, name: b.name, colour: b.colour, what: 'trust', tab: 0 } : null;
  }
  if (firstVisitShown) {
    const b = boxes?.get(firstVisitShown.box);
    const forTab = signingIn?.tab ?? 0;
    return b ? { box: b.id, name: b.name, colour: b.colour, what: 'sign-in', tab: tabs.has(forTab) ? forTab : 0 } : null;
  }
  return null;
}
const askUp = (): boolean => askFront && askNow() !== null;
// Puts the question in front or away, and moves the window's surface and the tab views to match.
function askTo(front: boolean): void {
  const want = front && askNow() !== null;
  if (askFront === want) return;
  askFront = want;
  stack();
  layout();
}

// Everything over the tabs except a box's question, which (H1) is not over them but in a tab of its own.
function raisedByOther(): boolean {
  return shellBusy
    || settingsOpen
    || moba !== null
    || mobaFault !== ''
    || waitingLink !== null
    || waitingPaste !== null
    || termMenu !== null
    || landAsk !== null
    || replaceAsked !== null
    || replaceManyAsked !== null;
}
function raised(): boolean {
  return raisedByOther() || askUp();
}

function stack(): void {
  if (!win || !shell) return;
  const over = raised();
  const changed = stackedOver !== over;
  stackedOver = over;
  if (over) {
    win.contentView.addChildView(shell);
    // Raising the window's own surface above the tabs is not the same as handing it the keyboard. Until
    // this line, a dialog opened in front of him while every key he pressed still went to the terminal
    // behind it: Enter answered the screen he had stopped looking at, and the only way to make the dialog
    // hear him was to click it first. Every dialog in the app is drawn on this surface, so this is the one
    // place it has to be done, and doing it anywhere else would be doing it once per dialog and forgetting.
    if (changed && !shell.webContents.isFocused()) shell.webContents.focus();
  } else {
    for (const t of tabs.values()) win.contentView.addChildView(t.view);
    // And when the surface goes back down the keyboard goes with it, to the tab in front rather than being
    // left on a window with nothing on it to type into.
    const front = tabs.get(active);
    // Only when it is not already where it belongs. Taking focus a view already holds puts the page's own
    // focus back to nothing, and a dialog of the pane's own that had just put the cursor on its safe answer
    // would lose it: the fix for one dialog would have broken another.
    if (changed && front && !front.view.webContents.isDestroyed() && !front.view.webContents.isFocused()) front.view.webContents.focus();
  }
}

// A view that was closed has no contents any more: every send goes through here, and a late message to a
// closed view is dropped, never a fault.
function sendTo(view: WebContentsView | null, channel: string, payload: unknown): void {
  const contents = view?.webContents as Electron.WebContents | undefined;
  if (contents && !contents.isDestroyed()) contents.send(channel, payload);
}

// When the last word on the status line was said. It is stamped here, in the one place every change to it
// passes through, rather than beside each of the sixty places that set it: one of those would be forgotten.
let doneSaid = '';
let doneAt = 0;
// Whether what the status line last said went wrong. Set beside the line itself, never worked out from the
// words: a window that read its own sentences to decide what colour to be would be guessing, and would get
// it wrong on the first sentence nobody thought of.
let doneBad = false;
// Whether this one is also said over the terminal, in the tab's own view, and not only on the status row.
// Only the copy says anything there (his, 2026-11-27: "make it only for copy and not copied, not all
// notifications"). It is an argument rather than a look at the words, because a window that read its own
// sentences to decide whether to shout would be guessing, and would guess wrong on the first sentence
// nobody thought of. The same reason doneBad is set beside the line rather than worked out from it.
let doneLoud = false;
let windowLeft = false; // the window was left for another one, and has not come back yet (F10)
const says = (text: string, bad = false, loud = false): void => {
  doneText = text;
  doneBad = bad;
  doneLoud = loud;
};

function tellShell(): void {
  // A new question (H1) comes to the front by itself; when none is left, nothing is in front but the tabs.
  const a = askNow();
  const key = a ? `${a.what}:${a.box}:${a.tab}` : '';
  if (key !== askKey) {
    askKey = key;
    const want = key !== '';
    if (askFront !== want) {
      askFront = want;
      stack();
      layout();
    }
  }
  if (doneText !== doneSaid) {
    doneSaid = doneText;
    doneAt = doneText === '' ? 0 : Date.now();
  }
  tellTitle();
  sendTo(shell, CH.shellState, shellState());
  // And the tab in front, which is the view that can actually show it. The window's own surface lies under
  // the tab views whenever no dialog is open, so a line drawn only there is drawn behind his terminal: he
  // copied thirty-six lines, the footer said so, and nothing appeared (his, 2026-11-27: "I dont see shit").
  const front = tabs.get(active);
  if (doneLoud && front && !front.view.webContents.isDestroyed()) sendTo(front.view, CH.tabSaid, { text: doneText, at: doneAt, bad: doneBad });
}

const frontTold = new Map<number, boolean>(); // what each tab's view was last told: in front, or not

// What the window calls itself. Berth draws its own title bar, so this is read in the taskbar and in Alt+Tab
// rather than on the window: with several boxes open, that is where a person tells one Berth window from the
// state of another (SSH-APP-DETAILS 2: "<box> . <place> of the active tab, so the taskbar says which box").
function tellTitle(): void {
  if (!win) return;
  const t = tabs.get(active);
  const i = t ? info(t) : null;
  const name = i?.box ? `${i.box.name}${t?.place ? ` · ${t.place}` : ''} · Berth` : 'Berth';
  if (win.title !== name) win.setTitle(name);
}

function layout(): void {
  if (!win || !shell) return;
  const { width, height } = win.getContentBounds();
  shell.setBounds({ x: 0, y: 0, width, height });
  for (const t of tabs.values()) {
    t.view.setBounds({ x: 0, y: BAR, width, height: Math.max(0, height - BAR - STATUS) });
    const front = t.id === active && !askUp();
    t.view.setVisible(front);
    if (frontTold.get(t.id) !== front) {
      frontTold.set(t.id, front);
      sendTo(t.view, CH.tabShown, front);
    }
  }
}

// A signature for a box's sign-in. Which key signs, and for which box, is decided here from the box the asking
// engine was aimed at when its tab was opened: nothing the engine says can name another. The key process then
// checks every field of the request itself.
async function signFor(box: Box, req: SignRequest): Promise<SignAnswer> {
  // Which algorithm this box's key may be asked for comes from the key itself, not from a constant: a key
  // brought in from a file (plan O1) can be of another kind than the ed25519 ones Berth makes.
  if (!keys || !gate?.unlocked || req.key !== box.id || !signsWith(box.publicKey).includes(req.algorithm)) {
    signsRefused++;
    return { error: 'refused' };
  }
  signsPassedOn++;
  const r = await keys.request('sign', { key: box.id, box: box.id, algorithm: req.algorithm, data: req.data });
  const signature = r['signature'];
  if (!r.ok || typeof signature !== 'string') {
    signsRefused++;
    return { error: String(r.error ?? 'refused').slice(0, 40) };
  }
  return { signature };
}

// Opens a tab: on a box (which must be pinned: there is no way to a box whose identity was never checked), in
// one of its places or in its starting folder; or, with no box, the skeleton's tab that the self-test uses.
// A tab opened with a name and a colour of its own is one the morning is putting back the way he left it.
// One order for the tabs: a box's tabs side by side, in the place its first tab holds, which is the rule the
// strip draws them by (groupsOf in src/ui/bar.tsx). Main kept them in the order they were opened, so Ctrl+Tab
// and Ctrl+Alt with a number went through an order nobody could see: box A, box B, box A again, while the
// strip showed A, A, B (F5, his, 2026-12-22). Kept after every change to what is open or where.
function keepBoxesTogether(): void {
  const groups = new Map<string, Tab[]>();
  for (const t of tabs.values()) {
    const key = t.box ? `box:${t.box.id}` : `tab:${t.id}`;
    const g = groups.get(key);
    if (g) g.push(t);
    else groups.set(key, [t]);
  }
  const together = [...groups.values()].flat();
  if (together.every((t, i) => [...tabs.keys()][i] === t.id)) return;
  tabs.clear();
  for (const t of together) tabs.set(t.id, t);
}

function openTab(boxId = '', place = '', ownName = '', ownColour = 0, signIn?: { password: string; putKeyOn: boolean }): Tab | null {
  if (!win || tabs.size >= TABS_MAX) return null;
  // A box whose key is not on it is signed in to with its password, as MobaXterm does (G1): whichever way it is
  // being opened, the sign-in screen comes first, and this place opens once it has its password.
  if (boxId !== '' && !signIn && boxes?.get(boxId)?.signIn === 'password' && boxes.get(boxId)!.pin !== '') {
    openFirstVisit(boxId, { place, own: ownName, ownColour });
    return null;
  }
  let box: Box | null = null;
  let aim: EngineAim = { stub: true };
  if (boxId !== '') {
    box = boxes?.get(boxId) ?? null;
    if (!box || box.pin === '') return null;
    const at = place === '' ? null : box.places.find((p) => p.name === place);
    if (place !== '' && !at) return null;
    // A tmux place is one session on the box, so it is one tab here. Opening it twice would attach the same
    // session to two tabs, which tmux draws at the smaller of the two sizes and types into both at once.
    if (at?.tmux && [...tabs.values()].some((t) => t.box?.id === box!.id && t.place === place)) {
      says(`${place} is already open`, true);
      tellShell();
      return null;
    }
    const keepsRunning = at?.tmux === true && TMUX_NAME.test(at.name) ? at.name : '';
    aim = { stub: false, box: { addr: addrOf(box), user: box.user, hostKey: box.pin, key: box.id, publicKey: box.publicKey, ...(signIn ? { password: signIn.password, putKeyOn: signIn.putKeyOn } : {}) }, shell: { folder: at ? at.folder : box.folder, tmux: keepsRunning, term: 'xterm-256color', cols: 120, rows: 40 } };
  }
  const aimedAt = box;
  const id = nextTabId++;
  // What became of the key put on in a password sign-in, acted on once per engine: proved, and the box is
  // signed in to with the key from now on; not, and he is told why, in one line, with the session he is in
  // left exactly as it is.
  let keyHeard: object | null = null;
  const keyCameBack = (): void => {
    const t = tabs.get(id);
    if (!t || !box || t.engine.link.keyOn === '' || keyHeard === t.engine) return;
    keyHeard = t.engine;
    const name = box.name;
    if (t.engine.link.keyOn === 'on') {
      void boxes?.keyIsOn(box.id).then((r) => {
        if (!r.ok) says(`Key on ${name}, not saved: ${r.error}`, true);
        tellShell();
      });
    // The verdict and what it means for him; the engine's own words are in the tab's log (F2).
    } else says(`Key failed on ${name}: password stays`, true);
  };
  // When a link is certainly gone, a new session opens by itself, after a wait the tab counts down.
  const maybeAgain = (): void => {
    const t = tabs.get(id);
    if (!t || t !== tab || !box) return;
    // A box whose key is not on it has nothing to open again with by itself: its password is not kept. R asks.
    if (boxes?.get(box.id)?.signIn === 'password') return;
    if (!mayOpenAgain(t.engine.link, t.againAt, t.cancelled)) return;
    t.reopen(false);
  };
  const origin = `app://tab-${id}`;
  // Its own partition (in memory only) and its own origin: nothing is shared with another tab.
  const ses = session.fromPartition(`tab-${id}`, { cache: false });
  harden(ses);
  // A tab never slows its box because its view is hidden: background throttling is off for tab views.
  const view = new WebContentsView({ webPreferences: viewPrefs(ses, 'preload-tab.js', false) });
  const hooks = {
    // An engine can outlive its tab for a moment (it ends after its view is closed): then only the shell is told.
    output: (bytes: Uint8Array) => {
      if (tabs.get(id) === tab) sendTo(view, CH.tabOutput, bytes);
    },
    state: () => {
      keyCameBack();
      maybeAgain();
      linkEnded(tab);
      transfersEndWithTheLink(tab);
      if (tabs.get(id) === tab) sendTo(view, CH.tabState, info(tab));
      tellShell();
    },
    link: () => {
      keyCameBack();
      maybeAgain();
      linkEnded(tab);
      transfersEndWithTheLink(tab);
      if (tabs.get(id) === tab) sendTo(view, CH.tabState, info(tab));
      tellShell();
    },
    // A box's own questions at a password sign-in (G1): to the sign-in screen, and only while that screen is
    // signing in this very tab. Anything else is nobody answering, and the sign-in ends.
    ask: (questions: string[], show: boolean[]) => askForTab(id, questions, show),
    // Text a box sent before sign-in: it goes to the tab's own view, for its terminal, and nowhere else.
    banner: (bytes: Uint8Array) => {
      if (tabs.get(id) === tab) sendTo(view, CH.tabBanner, bytes);
    },
    sign: (req: SignRequest) => (aimedAt ? signFor(aimedAt, req) : Promise.resolve({ error: 'refused' })),
    // A page of an answer about the box's files goes to the tab that asked, and nowhere else. A download's
    // pages pass through what main knows about it: where it is going, why its name is not the box's, and
    // whether the disk can hold it at all.
    filePage: (page: Record<string, unknown>) => {
      if (tabs.get(id) !== tab) return;
      const ask = typeof page['id'] === 'number' ? page['id'] : 0;
      const ours = mainAsks.get(comingKey(id, ask));
      if (ours) return ours(page);
      // A file is in the way of one being sent: the window asks about it, with what is there in front of the
      // person, instead of the strip simply saying no.
      const send = sendingNow.get(comingKey(id, ask));
      if (send) {
        const there = page['there'] as FileRow | undefined;
        if (there && typeof page['of'] === 'number') {
          // Held by its tab while the question is open, and still under its own number, so the refusal the
          // engine sends next is known for what it is and is not shown as the answer: the question is.
          sendingNow.set(comingKey(id, 0), send);
          askAboutReplacing(send, there, page['of']);
          return;
        }
        if (page['done'] === true) {
          if (page['error'] === 'already-there' && sendingNow.has(comingKey(id, 0))) return; // the question has it
          sendingNow.delete(comingKey(id, ask));
          // Whatever was chosen behind this one goes now. However this one ended: a queue that stopped at the
          // first refusal would leave the rest of what a person chose unsent and unsaid.
          //
          // After this turn, not inside it, as the three other places that move this queue on already do.
          // Called here it named the next file to the view before the view had been told this one ended,
          // so the strip carried two lines at once and a Cancel sat on a transfer that was already over:
          // a button that does nothing is worse than no button. The end goes down the channel first.
          setImmediate(() => nextQueued(tab));
          const was = comingBroke.get(comingKey(id, ask));
          comingBroke.delete(comingKey(id, ask));
          const why = page['error'];
          if (was) {
            if (typeof why === 'string' && WORTH_TAKING_UP.has(why)) broke.set(was.key, { size: was.size, mtime: was.mtime });
            else broke.delete(was.key);
          }
        }
      }
      // A file fetched to be carried: when it is there and whole it becomes draggable, exactly as a download
      // does, and the view is told so. Its pages are the view's own to show on the row it pressed.
      const carried = carrying.get(comingKey(id, ask));
      if (carried) {
        page = { ...page, carrying: true };
        if (page['landed'] === carried.name && page['error'] === undefined) {
          draggable.set(comingKey(id, ask), path.join(carried.into, carried.name));
          sendTo(view, CH.tabFilePage, { id: ask, draggable: true, carrying: true });
        }
        if (page['done'] === true) {
          carrying.delete(comingKey(id, ask));
          grabbing.delete(comingKey(id, ask));
        }
      }
      const mine = coming.get(comingKey(id, ask));
      if (mine) {
        // Where a download really landed is main's own knowledge, worked out before the engine was asked
        // (B4.2). When the engine says it is there and whole, that path becomes the one thing this tab may
        // drag out, named by the number of the ask and never by a path a view could say for itself.
        if (page['landed'] === mine.name && page['error'] === undefined) {
          draggable.set(comingKey(id, ask), path.join(mine.into, mine.name));
          sendTo(view, CH.tabFilePage, { id: ask, draggable: true });
        }
        if (page['done'] === true) {
          coming.delete(comingKey(id, ask));
          // A transfer that broke with bytes already written is written down, so the next try takes it up.
          const was = comingBroke.get(comingKey(id, ask));
          comingBroke.delete(comingKey(id, ask));
          const why = page['error'];
          if (was) {
            if (typeof why === 'string' && WORTH_TAKING_UP.has(why)) broke.set(was.key, { size: was.size, mtime: was.mtime });
            else broke.delete(was.key);
          }
        }
        page = { ...page, into: mine.into, ...(mine.why === '' ? {} : { renamed: mine.why }) };
      }
      // A failure that leaves nothing to act on is written down and carries its id to the window, so what he
      // reads on the row and what the log holds are the same failure. A refusal he can act on is an answer,
      // not a fault, and gets no number (WORTH_AN_ID says which is which).
      const stopped = page['error'];
      if (typeof stopped === 'string' && WORTH_AN_ID.has(stopped)) {
        page = {
          ...page,
          fault: faultLog().say({
            what: 'files',
            detail: `ask ${ask} stopped: ${stopped}`,
            tab: id,
            ...(tab.box ? { box: tab.box.id } : {}),
          }),
        };
      }
      sendTo(view, CH.tabFilePage, page);
    },
  };
  let engine = new Engine(ENGINE_BIN, ENGINE_HASHES, id, hooks, aim);
  // The password is the first engine's alone: what this tab keeps to open again with has none in it.
  if (!aim.stub && aim.box.password !== undefined) {
    const { password: _gone, putKeyOn: _asked, ...kept } = aim.box;
    aim = { ...aim, box: kept };
  }
  // One new session that signs in with a password, then back to what the tab keeps.
  let once: EngineAim | null = null;
  // A box's terminal is opened at the size its view really has, so the engine starts when the view has said
  // its size. A view that says nothing does not hold the tab up: after two seconds the engine starts anyway.
  let begun = false;
  const lastSize = { cols: 120, rows: 40 };
  const begin = (cols: number, rows: number): void => {
    if (cols >= 1 && rows >= 1) {
      lastSize.cols = cols;
      lastSize.rows = rows;
    }
    if (begun) return;
    begun = true;
    if (box) boxOpened(box.id);
    engine.openAt(cols, rows);
    void engine.start();
  };
  // A new session: a new engine, aimed at the same box and place, opened at the size the view has now.
  // The view keeps everything it has drawn, and is told plainly that this is a new session.
  let againTimer: NodeJS.Timeout | null = null;
  // forGood: the person pressed Cancel. A late word from the box (its process ending is one) must not
  // start the countdown again behind their back, so the tab remembers that they stopped it.
  const stopReopen = (forGood = false): void => {
    if (againTimer) clearTimeout(againTimer);
    againTimer = null;
    tab.againAt = 0;
    if (forGood) tab.cancelled = true;
    if (tabs.get(id) === tab) sendTo(view, CH.tabState, info(tab));
    tellShell();
  };
  const reopen = (now: boolean): void => {
    if (!box || tabs.get(id) !== tab) return;
    // Opened again by hand on a box whose key is not on it: its password, again, for this tab.
    if (once === null && boxes?.get(box.id)?.signIn === 'password') {
      openFirstVisit(box.id, { tab: id });
      return;
    }
    tab.cancelled = false;
    const wait = now ? waitForBox(box.id) : Math.max(AGAIN_AFTER_MS, waitForBox(box.id));
    if (againTimer) clearTimeout(againTimer);
    tab.againAt = Date.now() + wait;
    if (wait > 0) {
      againTimer = setTimeout(() => reopen(true), wait);
      againTimer.unref();
      sendTo(view, CH.tabState, info(tab));
      tellShell();
      return;
    }
    againTimer = null;
    tab.againAt = 0;
    tab.engine.close();
    tab.past.push(tab.engine);
    boxOpened(box.id);
    const aimNow = once ?? structuredClone(aim);
    once = null;
    engine = new Engine(ENGINE_BIN, ENGINE_HASHES, id, hooks, aimNow);
    tab.engine = engine;
    engine.openAt(lastSize.cols, lastSize.rows);
    sendTo(view, CH.tabAgain, null);
    void engine.start();
    sendTo(view, CH.tabState, info(tab));
    tellShell();
  };
  const signInAgain = (with_: { password: string; putKeyOn: boolean }): void => {
    if (aim.stub) return;
    once = { ...aim, box: { ...aim.box, password: with_.password, putKeyOn: with_.putKeyOn } };
    reopen(true);
  };
  const tab: Tab = { id, view, engine, past: [], begin, reopen, signInAgain, stopReopen, againAt: 0, cancelled: false, origin, box, place, own: ownName, ownColour };
  tabs.set(id, tab);
  keepBoxesTogether(); // a new tab on a box already open goes after that box's other tabs
  tabByContents.set(view.webContents.id, tab);
  win.contentView.addChildView(view);
  // A view added is added on top. A tab made while a dialog is up (the sign-in opens one to sign in with) went
  // over that dialog, and the box's own question for a code was asked behind his terminal (G1, 2026-12-22).
  if (raised() && shell) win.contentView.addChildView(shell);
  // A paste is a person's own doing, and main must have seen it: these two events reach main before the page
  // sees anything. The view is never asked, and never asks.
  view.webContents.on('before-input-event', (e, input) => {
    if (windowKey(input)) {
      e.preventDefault();
      return;
    }
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    const paste = (input.control && input.shift && key === 'v') || (input.control && key === 'v') || (input.shift && key === 'insert');
    if (paste) void pasteInto(tab, 'a paste key');
  });
  view.webContents.on('input-event', (_e, input) => {
    // Only the right button, and only the press: main is recording that it handed the view a real press.
    const mouse = input as { type?: string; button?: string; modifiers?: string[] };
    if (mouse.type !== 'mouseDown') return;
    if (mouse.button !== 'right' && !(mouse.modifiers ?? []).includes('rightbuttondown')) return;
    rightPresses.set(tab.id, Date.now());
  });
  view.webContents.on('context-menu', (_e, params) => {
    // Right-click pastes, as MobaXterm does. Only a real click on the terminal, never a menu asked for in code.
    // The view is asked what the press landed on, because this event carries no modifier and no idea what is
    // under the pointer, and it has a moment to answer. A press with Shift held opens the terminal's menu on
    // the window's own surface; anything else, and no answer at all, pastes. Main stays the decider: the
    // worst a view can do here is lose its own paste or ask for a menu, and neither of those reaches a box.
    if (params.x < 0 || params.y < 0) return;
    // The press main itself saw. Without one this menu came from the view alone, and nothing is done with it.
    const pressed = rightPresses.get(tab.id);
    if (pressed === undefined || Date.now() - pressed > RIGHT_PRESS_GOOD_FOR_MS) {
      rightClicksUnpressed++;
      return;
    }
    rightPresses.delete(tab.id); // one press, one menu: a second menu needs a second press
    rightClicksSeen++;
    const asked: RightClick = { x: params.x, y: params.y + BAR, at: Date.now(), answered: false };
    rightClicks.set(tab.id, asked);
    // Forgotten at the press, so what it holds can only be this press's answer. It kept the last answer of
    // the run, so a view that never answered at all read exactly like a view that said "menu", and those
    // two are the difference between a menu that was lost and a clipboard that went into his box.
    lastRightClick = '';
    if (labHoldsRightClick > 0) setTimeout(() => sendTo(tab.view, CH.tabRightClick, true), labHoldsRightClick).unref();
    else sendTo(tab.view, CH.tabRightClick, true);
    setTimeout(() => {
      if (asked.answered || rightClicks.get(tab.id) !== asked) return;
      asked.answered = true;
      void pasteInto(tab, 'a right-click');
    }, RIGHT_CLICK_WAIT_MS).unref();
  });
  view.webContents.once('did-finish-load', () => {
    sendTo(view, CH.tabState, info(tab));
    sendTo(view, CH.tabShown, id === active);
    sendTo(view, CH.tabPace, pace.share);
    // How big this tab's list starts. It is sent once, as the view comes up: changing it later is about the
    // next tab, not about this one, because a list that resized itself under a reading hand would be worse
    // than one that waits (BUILD-RULES 2.4).
    sendTo(view, CH.tabSettings, { paneSize: paneSizeOf.get(id) ?? boxes?.settings.paneSize ?? 1, columns: boxes?.settings.columns ?? {}, columnsOff: boxes?.settings.columnsOff ?? [], rules: colourRules, folder: folderOf.get(id) ?? '', termZoom: boxes?.settings.termZoom ?? 0, filesShare: boxes?.settings.filesShare ?? 0 });
  });
  void view.webContents.loadURL(`${origin}/index.html`);
  if (box) setTimeout(() => begin(120, 40), 2000).unref();
  else begin(0, 0);
  active = id;
  rememberTabs();
  layout();
  tellShell();
  return tab;
}

// ---- The window's own keys ----
// Which tab is in front is the window's business, not a box's, so these presses are taken here in main, before
// any view is given them. That is what makes them work the same wherever the focus happens to be: the
// terminal, the row of files, a file open in the viewer, or a file held ready to be dragged. A page cannot
// swallow them and a box is never sent them.
//
// Only presses no box can want are taken. Ctrl+Tab and Ctrl+Shift+Tab cannot be written as bytes to a box at
// all, and Ctrl+Alt+a number is nobody's: Ctrl with a number alone is not free (Ctrl+2 is a zero byte to a
// terminal, Ctrl+6 and Ctrl+8 are bytes too), and neither are Ctrl+PageUp and Ctrl+PageDown, which real
// programs on a box use to move between their own windows. Those stay the box's.
const typedInto = new Map<number, number>(); // bytes a person has typed into each tab, and nothing else has
// Per tab: something is at its prompt and not yet run. A yes or a no; what he typed never leaves the view
// (plan B2.7). It is here so a paste that would run on arrival can be stopped before it is glued onto the
// half-written command already there.
const typedAtPrompt = new Map<number, boolean>();
let keysRefused = 0; // a window key pressed where the window is not the person's to drive: counted, never acted on
let bellsHeard = 0; // how many bells were said, for the lab: the ones refused for coming too fast are counted as drops

function goToTab(id: number): void {
  if (!tabs.has(id)) return;
  // A menu about one terminal never stands over another one.
  if (termMenu && termMenu.tab !== id) closeTermMenu(`going to tab ${id} from ${termMenu.tab}`);
  active = id;
  // A mark says "something happened here while you were elsewhere". Looking at the tab is the answer to it,
  // so it goes the moment the tab is in front, and never needs a press of its own.
  const said = doingNow.get(id);
  if (said && (said.finishedMs > 0 || said.unseen)) doingNow.set(id, { ...said, finishedMs: 0, unseen: false });
  meter.tabSwitchBegins(id);
  frontTold.delete(id); // told again even if it was in front already: its frame ends the switch
  layout();
  // The tab that came forward takes the keyboard with it. Without this the keys reach whatever held the
  // focus before the switch, and once that view is behind, nothing is listening at all: Ctrl+Tab moved him
  // once and then did nothing until he clicked the window (2026-11-21, his). A window's own dialog is the
  // exception: while one is up the keyboard is the dialog's, and stack() hands it back when it goes.
  if (!raised()) {
    const front = tabs.get(id);
    if (front && !front.view.webContents.isDestroyed() && !front.view.webContents.isFocused()) front.view.webContents.focus();
  }
  tellShell();
}

// Answers the press, and says whether it was this window's to answer. True means no view ever sees it.
function windowKey(input: { type: string; key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean }): boolean {
  if (input.type !== 'keyDown' || !input.control || input.meta) return false;
  const digit = input.alt && input.key.length === 1 && input.key >= '1' && input.key <= '9';
  const step = !input.alt && input.key === 'Tab';
  // The whole terminal, selected and copied. Ctrl+A stays the shell's own, which is the start of the line:
  // taking that from him would be the app typing over a key his hands already know (his words, 2026-11-15).
  const whole = !input.alt && input.shift && (input.key === 'A' || input.key === 'a');
  // And Ctrl+Shift+S puts the same thing in a file instead. Ctrl+S stays the shell's own.
  const toFile = !input.alt && input.shift && (input.key === 'S' || input.key === 's');
  // And Ctrl+Shift+F opens the field that finds words in what the box has printed. Ctrl+F stays the shell's
  // own: it is forward a character in every shell his hands already know.
  const findIt = !input.alt && input.shift && (input.key === 'F' || input.key === 'f');
  if (!digit && !step && !whole && !toFile && !findIt) return false;
  // A dialog of the window's own is in front, or the window is not the one being typed into: the press is not
  // this person's doing here, so nothing moves. It is still taken, so no view is given a key meant for main.
  // A box's question in front (H1) does not hold the tab keys: Ctrl+Tab is a way out of it, as a press on a tab is.
  if (raisedByOther() || !inUse()) {
    keysRefused++;
    return true;
  }
  const ids = [...tabs.keys()];
  if (whole || toFile) {
    const tab = tabs.get(active);
    if (!tab) {
      says(whole ? 'There is no tab to copy' : 'There is no tab to save', true);
      tellShell();
      return true;
    }
    sendTo(tab.view, whole ? CH.tabWhole : CH.tabSaveAsk, true);
    return true;
  }
  if (findIt) {
    const tab = tabs.get(active);
    if (!tab) {
      says('There is no tab to search', true);
      tellShell();
      return true;
    }
    sendTo(tab.view, CH.tabFind, true);
    return true;
  }
  if (step) {
    // A new box's waiting entry (H1) is a place on the strip, after the tabs: Ctrl+Tab steps through it too.
    const ask = askNow();
    const places: (number | 'ask')[] = [...ids, ...(ask && ask.tab === 0 ? ['ask' as const] : [])];
    if (places.length < 2) {
      says('This is the only tab', true);
      tellShell();
      return true;
    }
    const here = askUp() && ask?.tab === 0 ? 'ask' : active;
    const at = Math.max(0, places.indexOf(here));
    const next = places[(at + (input.shift ? places.length - 1 : 1)) % places.length]!;
    if (next === 'ask') {
      askTo(true);
      tellShell();
      return true;
    }
    askTo(ask?.tab === next);
    goToTab(next);
    return true;
  }
  // Ctrl+Alt and a number: that tab, counting from the left. 9 is the last one, however many there are, which
  // is what every tabbed window does and what a person reaches for when there are more than nine.
  const want = Number(input.key);
  const id = want === 9 ? ids[ids.length - 1] : ids[want - 1];
  if (id === undefined) {
    says(`There is no tab ${want}`, true);
    tellShell();
    return true;
  }
  askTo(askNow()?.tab === id);
  goToTab(id);
  return true;
}

function closeTab(id: number): void {
  const tab = tabs.get(id);
  if (!tab || !win) return;
  tab.engine.close();
  tabs.delete(id);
  tabByContents.delete(tab.view.webContents.id);
  win.contentView.removeChildView(tab.view);
  closedViews.add(tab.view.webContents.id);
  tab.view.webContents.close();
  meter.forget(id);
  frontTold.delete(id);
  protectedPaste.delete(id);
  paneSizeOf.delete(id); // the size belonged to that tab, and the tab has gone
  folderOf.delete(id);
  rightClicks.delete(id); // a press on a tab that has gone answers nothing
  rightPresses.delete(id);
  typedInto.delete(id);
  typedAtPrompt.delete(id);
  if (termMenu?.tab === id) closeTermMenu('its tab closed'); // and its menu goes with it rather than standing over another tab
  queuedToSend.delete(id); // a tab that has gone takes what it still had to send with it
  replaceBatch.delete(id);
  if (replaceManyAsked?.tab === id) answerReplaceMany?.(null);
  for (const key of [...draggable.keys()]) if (key.startsWith(`${id}:`)) draggable.delete(key); // and what it could drag out
  for (const key of [...grabbing]) if (key.startsWith(`${id}:`)) grabbing.delete(key);
  for (const key of [...carrying.keys()]) if (key.startsWith(`${id}:`)) carrying.delete(key);
  // The copies it fetched for carrying go with it: they were never his files, only Berth's way of handing one
  // to Windows, and a tab that has gone has nothing left to hand over.
  void rm(path.join(carryIn, String(id)), { recursive: true, force: true }).catch(() => undefined);
  if (waitingPaste?.shown.tab === id) closePaste(false);
  if (waitingLink?.tab === id) closeLink(false);
  tab.stopReopen();
  const wasFront = active === id;
  if (wasFront) active = [...tabs.keys()].pop() ?? 0;
  // What is open is written down as it changes, so the morning has something to offer. The one tab closing
  // on the way out is not the moment to write: the way out writes everything at once.
  if (!closingForGood) rememberTabs();
  layout();
  // The tab that comes forward takes the keyboard with it, as it does when he switches to it (2026-12-22,
  // found by a probe that closed a tab and then pasted). Without this the keyboard stayed with the view that
  // had just been closed: keys, Ctrl+V and a right press reached nothing until he clicked the window, and a
  // copy made by selecting was refused in silence, because no surface of the window had the keyboard.
  if (wasFront && !closingForGood && !raised()) {
    const next = tabs.get(active);
    if (next && !next.view.webContents.isDestroyed() && !next.view.webContents.isFocused()) next.view.webContents.focus();
  }
  tellShell();
}
// The app is on its way out: what is open is written down once, now, and every later change is left alone.
let closingForGood = false;

// Routing is by sender: which process sent a message decides what it may reach. Nothing in the message does.
function fromMainFrameOf(e: IpcMainEvent, origin: string): boolean {
  const frame = e.senderFrame;
  return !!frame && frame === e.sender.mainFrame && frame.origin === origin;
}

ipcMain.on(CH.tabInput, (e, bytes: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || !(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > INPUT_MAX) {
    drop('tab:input', e);
    return;
  }
  tab.engine.input(bytes);
  // Counted, per tab, for one reason: nothing in Berth is ever typed into a shell by the app (plan B2.5),
  // and the only way to hold anything to that is to count what really went down this one path and show the
  // count. Everything a person types passes here, and so would anything the app sent, which is what makes a
  // count that does not move the proof that nothing was sent.
  typedInto.set(tab.id, (typedInto.get(tab.id) ?? 0) + bytes.byteLength);
});

ipcMain.on(CH.tabTaken, (e, total: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return drop('tab:taken', e);
  // What this session's engine has had taken: the page's count less what every earlier engine of this tab
  // handed it. Below nought, the page is still drawing an earlier session's output, and nothing of this one
  // is taken yet.
  const own = total - tab.past.reduce((n, old) => n + old.handedOn(), 0);
  if (own > 0 && !tab.engine.taken(own)) drop('tab:taken', e);
});

// A tab says what its terminal is doing. Three states and a number: nothing a view sends here is drawn as
// its own words, and nothing it says reaches another tab or a box. A tab in front has nothing to say, because
// he is looking at it (plan B2.7).
ipcMain.on(CH.tabDoing, (e, doing: unknown, finishedMs: unknown, typed: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:doing', e);
  if (doing !== 'unknown' && doing !== 'idle' && doing !== 'running') return drop('tab:doing', e);
  if (typeof finishedMs !== 'number' || !Number.isFinite(finishedMs) || finishedMs < 0 || finishedMs > LONGEST_MS) return drop('tab:doing', e);
  if (typeof typed !== 'boolean') return drop('tab:doing', e);
  typedAtPrompt.set(tab.id, typed);
  const was = doingNow.get(tab.id) ?? { doing: 'unknown' as const, finishedMs: 0, unseen: false };
  const behind = active !== tab.id;
  const took = Math.round(finishedMs);
  const said: { doing: 'unknown' | 'idle' | 'running'; finishedMs: number; unseen: boolean } = { doing, finishedMs: behind && took > 0 ? took : 0, unseen: behind ? was.unseen || took > 0 : false };
  doingNow.set(tab.id, said);
  // The one notification he asked for: something that took a while has ended in a tab he is not looking at,
  // and the window itself is not in front. Every word of it is main's own, from the box list and a clock.
  if (behind && took >= WORTH_TELLING_MS && !inUse()) tellHim(tab, took);
  tellShell();
  if (tabs.get(tab.id) === tab) sendTo(tab.view, CH.tabState, info(tab));
});

// The bell. A box rings it to say "look at this", and until now Berth dropped it on the floor: nothing in
// the app listened at all. It is said the way every other thing that happened is said, in the one place
// those words live, with the clock on it, and the tab is marked when he is not looking at it, exactly as a
// command that finished behind marks it. No sound: a box that can make this machine beep can make it beep
// a thousand times, and an app that beeps is an app he mutes and then never hears about anything.
//
// How often a box may say it is main's to decide, not the box's. Without this a box in a loop owns Berth's
// own line and nothing else can be read there; the ones refused are counted like every other refusal.
//
// A bell too soon after the last is quieted and counted, never written to the fault log: it is a box being
// a box (bash beeps on every Tab with nothing to complete), not a view asking for something it may not
// have. Logged as a refusal, two quick beeps read in his log as a fault (2026-12-22, 08:29). A bell from
// anywhere but the tab's own page is still a refusal, and still logged.
const BELL_APART_MS = 2_000;
const bellLast = new Map<number, number>();
let bellsQuieted = 0;
ipcMain.on(CH.tabBell, (e) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:bell', e);
  const now = Date.now();
  const last = bellLast.get(tab.id) ?? 0;
  if (now - last < BELL_APART_MS) return void bellsQuieted++;
  bellLast.set(tab.id, now);
  bellsHeard++;
  if (active !== tab.id) {
    const was = doingNow.get(tab.id) ?? { doing: 'unknown' as const, finishedMs: 0, unseen: false };
    doingNow.set(tab.id, { ...was, unseen: true });
  }
  says(`${tab.box?.name ?? 'The box'} rang the bell`);
  tellShell();
});

// Pinning a folder on this tab's box (his, per box, 2026-11-20). The view asks; main decides. What a box
// could call a folder is main's rule and not the view's, the write goes into the locked list where the rest
// of his own things are, and the box goes back to every tab on it so a pin made in one tab shows in the
// others at once.
ipcMain.on(CH.tabPinFolder, (e, path: unknown, on: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:pin-folder', e);
  if (typeof path !== 'string' || typeof on !== 'boolean') return drop('tab:pin-folder', e);
  // A folder on a box: absolute, no newline, nothing that is not a path, and short enough to be one. The
  // same shape every other path this app takes from a view has to have (plan B2.7).
  if (!pinnable(path)) return drop('tab:pin-folder', e);
  const box = tab.box ? boxes?.get(tab.box.id) : undefined;
  if (!box || !boxes) return drop('tab:pin-folder', e);
  const had = box.pinnedFolders ?? [];
  const next = on ? [path, ...had.filter((p) => p !== path)].slice(0, PINS_KEPT) : had.filter((p) => p !== path);
  if (JSON.stringify(next) === JSON.stringify(had)) return;
  void boxes.setPinnedFolders(box.id, next).then((saved) => {
    if (!saved.ok) {
      says(`Not pinned: ${String(saved.error ?? '')}`, true);
      tellShell();
      return;
    }
    // Every tab on this box, not only the one that asked: the same box's folders are the same everywhere.
    for (const t of tabs.values()) if (t.box?.id === box.id && !t.view.webContents.isDestroyed()) sendTo(t.view, CH.tabState, info(t));
    says('');
    tellShell();
  });
});

// Windows' own way of saying something happened while he was elsewhere. It names the box and the place from
// main's own list and says how long the command took; it never carries anything a box or a view wrote, and
// pressing it brings that tab to the front.
function tellHim(tab: Tab, took: number): void {
  // The decision is counted before anything is drawn: whether this machine can show a notification at all is
  // the machine's business, and what the lab holds main to is deciding to tell him and nothing more.
  wouldTell++;
  if (!Notification.isSupported()) return;
  const box = tab.box ? (boxes?.get(tab.box.id) ?? tab.box) : null;
  const where = box ? `${box.name}${tab.place ? ` \u00b7 ${tab.place}` : ''}` : 'a tab';
  const note = new Notification({ title: `${where}: a command finished`, body: `It took ${howLong(took)}.`, silent: true });
  note.on('click', () => {
    if (!tabs.has(tab.id)) return;
    win?.show();
    goToTab(tab.id);
  });
  note.show();
  notified++;
}
let wouldTell = 0; // how many times main decided he should be told, for the lab
let notified = 0; // how many times one was really shown on this machine

// How long something took, in the words a person uses for it: seconds under a minute, then minutes, then
// hours and minutes. Main's own words, always.
export function howLong(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hour${h === 1 ? '' : 's'}${rest > 0 ? ` and ${rest} minute${rest === 1 ? '' : 's'}` : ''}`;
}

ipcMain.on(CH.tabResize, (e, cols: unknown, rows: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || !tab.engine.resize(cols as number, rows as number)) return drop('tab:resize', e);
  tab.begin(cols as number, rows as number);
});

// The tab's own file browser asks its own box, and nothing else. A path is a box's to understand, so main
// checks only that it is a plain string of a sane length and hands it on; what it means is worked out on the
// box itself and every answer names the folder as the box names it.
// Files dragged in from Windows and dropped on a tab's file browser, which is how he moves a file to a box
// every day (his, and the whole reason this app exists beside MobaXterm). The paths come from that tab's own
// preload, which read them off the drop itself; a page cannot reach this channel with a file of its own
// choosing, because a File a page builds has no path to give. From here it is the same send as one chosen in
// the chooser, down to the same queue and the same checks.
let droppedAsks = 0;
ipcMain.on(CH.tabDropped, (e, what: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:dropped', e);
  const a = what as Record<string, unknown> | null;
  const folder = a?.['folder'];
  const paths = a?.['paths'];
  if (!a || typeof folder !== 'string' || folder === '' || folder.length > 4096 || !Array.isArray(paths) || paths.length === 0) return drop('tab:dropped', e);
  const real = paths.filter((p): p is string => typeof p === 'string' && p !== '' && p.length <= 4096).slice(0, MOST_AT_ONCE);
  if (real.length === 0) return drop('tab:dropped', e);
  if (!win || !gate?.unlocked) return;
  // An id of main's own, from a range the view's own asks never reach, so a drop cannot be answered as if it
  // were an ask a page made and a page cannot stop or claim it by guessing a number.
  droppedAsks += 1;
  const id = 900_000_000 + droppedAsks;
  sendTo(tab.view, CH.tabFilePage, { id, alsoSending: path.basename(real[0]!), droppedInto: folder });
  settling.add(comingKey(tab.id, id));
  void sendThese(tab, id, folder, real);
});

// A column of a tab's file list dragged to a new width. It is saved and every tab is told, so the shape he
// set is the shape every tab has: columns that differ from tab to tab are columns he has to read twice.
ipcMain.on(CH.tabColumns, (e, widths: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:columns', e);
  const said = widths as Record<string, unknown> | null;
  if (!said || typeof said !== 'object' || Array.isArray(said)) return drop('tab:columns', e);
  const w = (said['widths'] ?? {}) as Record<string, unknown>;
  const keep: Record<string, number> = {};
  for (const name of ['name', 'size', 'changed', 'owner']) {
    const at = w[name];
    if (typeof at === 'number' && Number.isFinite(at) && at >= 20 && at <= 4000) keep[name] = Math.round(at);
  }
  // And which of them he turned off. Name is never one: a list of files without their names is not a list,
  // whatever a view asks for.
  const rawOff = said['off'];
  const gone: ('size' | 'changed' | 'owner' | 'time')[] = [];
  if (Array.isArray(rawOff)) {
    for (const one of rawOff) if ((one === 'size' || one === 'changed' || one === 'owner' || one === 'time') && !gone.includes(one)) gone.push(one);
  }
  void (async () => {
    await boxes?.setSettings({ columns: keep, columnsOff: gone });
    for (const t of tabs.values()) sendTo(t.view, CH.tabSettings, { paneSize: boxes?.settings.paneSize ?? 1, columns: boxes?.settings.columns ?? {}, columnsOff: boxes?.settings.columnsOff ?? [], rules: colourRules, folder: folderOf.get(t.id) ?? '' });
  })();
});

ipcMain.on(CH.tabFileAsk, (e, ask: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:file-ask', e);
  const a = ask as Record<string, unknown> | null;
  const id = a?.['id'];
  const what = a?.['do'];
  const where = a?.['path'];
  const doing = what === 'list' || what === 'stat' || what === 'space' || what === 'read' || what === 'get' || what === 'put' || what === 'hash' || what === 'delete' || what === 'trash' || what === 'cantrash' || what === 'restore' || what === 'empty' || what === 'cancel' || what === 'unqueue' || what === 'grab' || what === 'rename' || what === 'folder';
  if (!a || typeof id !== 'number' || !Number.isInteger(id) || id < 1 || !doing || typeof where !== 'string' || where.length > 4096) {
    return drop('tab:file-ask', e);
  }
  // Bringing a file over is the one ask that touches the PC, so the view's part of it ends here: it names a
  // file on its own box and nothing else. Where the file lands, and what it is called when it gets there, are
  // main's to decide (plan B2.7).
  // Written down before either of them is started, because both begin by waiting on something and a stop that
  // arrives in that first moment would otherwise find nothing to stop.
  if (what === 'get' || what === 'put') {
    settling.add(comingKey(tab.id, id));
    if (what === 'get') void bringOver(tab, id, where);
    else void sendOver(tab, id, where);
    return;
  }
  // Fetching a small file so it can be carried out of the window. It is the same ask as a download in every
  // way a box can see; what differs is where it lands, which is Berth's own folder and never his (plan B4.5).
  if (what === 'grab') {
    const key = comingKey(tab.id, id);
    if (grabbing.has(key)) return;
    grabbing.add(key);
    void grabOver(tab, id, where);
    return;
  }
  // A stop is written down here as well as passed on, always, and for a moment afterwards. A transfer main
  // has taken in has not reached an engine yet, and one that has may finish before the stop lands: between
  // those two there is a gap a stop can fall into, and a stop that falls into it is a button that did
  // nothing. Written down, it is seen by whichever of the two is still to come.
  if (what === 'cancel') {
    const key = comingKey(tab.id, id);
    settling.add(`stop:${key}`);
    setTimeout(() => settling.delete(`stop:${key}`), 30_000).unref();
    if (settling.has(key)) return;
  }
  // Dropping what a tab still has to send. It never reaches a box: it is a list main is holding, and this
  // empties it. What is already moving is not touched, because that is its own transfer with its own Stop.
  if (what === 'unqueue') {
    const had = queuedToSend.get(tab.id)?.paths.length ?? 0;
    queuedToSend.delete(tab.id);
    sendTo(tab.view, CH.tabFilePage, { id, done: true, waiting: 0, unqueued: had });
    return;
  }
  // Which hash a box may be asked for is written down here and nowhere else: a view may ask for one of two
  // and can name no other, so no command of a view's choosing can reach a box through this (plan B2.5).
  if (what === 'hash') {
    const which = a['which'];
    if (which !== 'sha256' && which !== 'md5') return drop('tab:file-ask', e);
    if (!tab.engine.askFiles({ id, do: 'hash', path: where, name: which })) return drop('tab:file-ask', e);
    return;
  }
  // Putting something back names one thing inside the trash, and that name came from the box itself a moment
  // ago. It is passed on as a name and never as a path: the engine looks it up in that trash's own record.
  if (what === 'restore') {
    const name = a['name'];
    if (typeof name !== 'string' || name === '' || name.length > 512 || name.includes('/') || name.includes('\\')) return drop('tab:file-ask', e);
    if (!tab.engine.askFiles({ id, do: 'restore', path: where, name })) return drop('tab:file-ask', e);
    filesAsked.set('restore', (filesAsked.get('restore') ?? 0) + 1);
    return;
  }
  // A new name for something, or one new folder. The name is one name and never a path: main holds to that
  // here, and the engine holds to it again on the other side, because a name that can hold a slash is a name
  // that can move a file anywhere on the box (plan B2.7).
  if (what === 'rename' || what === 'folder') {
    const name = a['name'];
    if (typeof name !== 'string' || !aName(name)) return drop('tab:file-ask', e);
    if (!tab.engine.askFiles({ id, do: what, path: where, name })) return drop('tab:file-ask', e);
    filesAsked.set(what, (filesAsked.get(what) ?? 0) + 1);
    filesAskedWhere.set(what, where);
    return;
  }
  // A delete that cannot be undone. Main passes the request on and nothing more: whether it is allowed is
  // the box's to answer, and the engine looks for a trash itself and refuses wherever one could have been
  // made. Anything but exactly true is a plain delete, so a view cannot smuggle one through with a value
  // that merely looks true.
  if (what === 'delete') {
    const forever = a['forever'] === true;
    if (!tab.engine.askFiles(forever ? { id, do: 'delete', path: where, forever: true } : { id, do: 'delete', path: where })) return drop('tab:file-ask', e);
    filesAsked.set(forever ? 'delete-forever' : 'delete', (filesAsked.get(forever ? 'delete-forever' : 'delete') ?? 0) + 1);
    filesAskedWhere.set('delete', where);
    return;
  }
  if (!tab.engine.askFiles({ id, do: what, path: where })) return drop('tab:file-ask', e);
  filesAsked.set(what, (filesAsked.get(what) ?? 0) + 1);
  filesAskedWhere.set(what, where);

});
// One name a person typed for something on a box: a name on its own. A slash would make it a path, and a
// control character would let it lie in anything drawn or written as lines; the length is what boxes hold to.
const aName = (name: string): boolean => {
  if (name === '' || name.length > 255 || name === '.' || name === '..') return false;
  if (name.includes('/')) return false;
  for (const ch of name) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
};

// What a view has asked of its box's files, by kind, for the lab to say which asks really left main, and
// the path of the last of each kind: a probe that counts asks alone cannot tell an ask that did something
// from one the engine was always going to refuse.
const filesAsked = new Map<string, number>();
const filesAskedWhere = new Map<string, string>();

// ---- Downloads: what main decides (plan B4.2, B4.3) ----
// One folder holds everything brought over from a box, so a download can never land anywhere else and a person
// has one place to look. The name is worked out from the box's name for the file (common/landing.ts) and then
// made free of whatever is already in the folder: a download never writes over a file that is already there.
// Where everything brought over from a box lands. His own choice when he has made one, and Berth's own folder
// under his downloads when he has not. It is read fresh every time rather than kept, so a change takes hold on
// the next download and not on the next start.
const downloadsInto = (): string => {
  const chosen = boxes?.settings.downloads ?? '';
  if (chosen !== '') return chosen;
  return LAB_PROFILE ? path.join(LAB_PROFILE, 'downloads') : path.join(app.getPath('downloads'), 'Berth');
};
// The settings are on screen. Opening them changes nothing: it is a screen, not an action.
let settingsOpen = false;

// ---- The first visit (decision O2) ----
// Signing in to a box with its own password, as MobaXterm does (G1, 2026-12-21). It was decision O2's one
// first visit until then, behind a paste that had to be run on the box from somewhere else: Berth could not
// get into a new box at all, and he put MobaXterm back on his machine to reach one.
//
// The screen opens for a box whose key is not on it yet (signIn: 'password'), whichever way the box is opened:
// Trust on a new box, the Boxes menu, a place, the morning's tabs, R on a tab whose link has gone. Only a
// pinned box: the identity is settled before the field is drawn, which is still the whole of the argument.
// What is typed goes to one tab's engine on one message and is let go of here and there at once: it is not
// in the list, the log, the window's state, or kept for a reconnect.
let firstVisitShown: FirstVisitShown | null = null;
// Set only while a box's own questions are on the screen, and taken away the moment they are answered or the
// sign-in ends: there is never a way to hand answers to a sign-in that is not asking for them.
let answerFirstVisit: ((answers: string[] | null) => void) | null = null;
// Kept for the lab's own wiring from before G1; nothing in the app calls it now.
let firstVisit: ReturnType<typeof firstVisitWith> = () => Promise.resolve({ ok: false, cause: 'protocol', detail: 'the app is not ready' });
let labWatchesVisits: ((v: { addr: string; user: string; hostKey: string; password: string; command: string }) => Visited) | null = null;
void firstVisit;
void labWatchesVisits;
// What the screen on show is for: which place to open, under what name, or which tab to sign in again. Main's
// own; the window is told only the box, its name, its user and its address.
interface SigningIn { box: string; place: string; own: string; ownColour: number; tab: number }
let signingIn: SigningIn | null = null;
// More than one box can want a password at once (the morning's tabs): each waits its turn, in order.
const waitingToSignIn: SigningIn[] = [];

function openFirstVisit(id: string, want: Partial<SigningIn> = {}): void {
  const box = boxes?.get(id);
  if (!box || !gate?.unlocked) return;
  if (box.pin === '') {
    says('That box has not been checked yet', true);
    return tellShell();
  }
  const ask: SigningIn = { box: id, place: want.place ?? '', own: want.own ?? '', ownColour: want.ownColour ?? 0, tab: want.tab ?? 0 };
  if (firstVisitShown) {
    // One screen at a time; the same box and place asked twice is asked once.
    if (!waitingToSignIn.some((w) => w.box === ask.box && w.place === ask.place && w.tab === ask.tab) && !(signingIn && signingIn.box === ask.box && signingIn.place === ask.place && signingIn.tab === ask.tab)) waitingToSignIn.push(ask);
    return;
  }
  signingIn = ask;
  firstVisitShown = { box: id, name: box.name, user: box.user, addr: addrOf(box), phase: 'asking', said: '', error: '', detail: '', asked: [] };
  stack();
  tellShell();
}

function closeFirstVisit(): void {
  firstVisitShown = null;
  signingIn = null;
  signingTab = 0;
  // A screen closed while the box is waiting for answers is an answer of its own: nobody is answering.
  answerFirstVisit?.(null);
  answerFirstVisit = null;
  stack();
  tellShell();
  const next = waitingToSignIn.shift();
  if (next) openFirstVisit(next.box, next);
}

// The password, to one tab: a new one on the place asked for, or the tab that asked again. The screen stays
// until the box has answered: up, and it goes; a password the box would not take, and it asks again, as
// MobaXterm does; anything else, and it says what.
function runFirstVisit(id: string, password: string, useKey: boolean): void {
  const shown = firstVisitShown;
  const want = signingIn;
  const box = boxes?.get(id);
  if (!shown || !want || shown.box !== id || want.box !== id || (shown.phase !== 'asking') || !box || box.pin === '') return;
  if (password === '' || password.length > INPUT_MAX) {
    firstVisitShown = { ...shown, error: 'no-password', detail: 'A password has to be typed' };
    return tellShell();
  }
  const again = want.tab !== 0 ? tabs.get(want.tab) : undefined;
  let tab: Tab | null = null;
  if (again) {
    again.signInAgain({ password, putKeyOn: useKey });
    tab = again;
  } else tab = openTab(id, want.place, want.own, want.ownColour, { password, putKeyOn: useKey });
  if (!tab) {
    firstVisitShown = { ...shown, phase: 'failed', error: 'no-tab', detail: '' };
    return tellShell();
  }
  firstVisitShown = { ...shown, phase: 'visiting', error: '', detail: '' };
  tellShell();
  watchSignIn(id, tab, !again);
}

// The tab the screen is signing in now, so a box's questions are shown only for it.
let signingTab = 0;

function askForTab(tabId: number, questions: string[], show: boolean[]): Promise<string[] | null> {
  const shown = firstVisitShown;
  if (!shown || signingTab !== tabId || shown.phase !== 'visiting') return Promise.resolve(null);
  return new Promise((give) => {
    firstVisitShown = { ...shown, phase: 'answering', error: '', detail: '', asked: questions.map((q, i) => ({ question: q, show: show[i] === true })) };
    answerFirstVisit = (answers) => {
      answerFirstVisit = null;
      if (firstVisitShown && signingTab === tabId) firstVisitShown = { ...firstVisitShown, phase: 'visiting', asked: [] };
      tellShell();
      give(answers);
    };
    tellShell();
  });
}

function watchSignIn(id: string, tab: Tab, made: boolean): void {
  signingTab = tab.id;
  const look = setInterval(() => {
    if (firstVisitShown?.box !== id || (firstVisitShown.phase !== 'visiting' && firstVisitShown.phase !== 'answering')) return clearInterval(look);
    const t = tabs.get(tab.id);
    if (!t) {
      clearInterval(look);
      return closeFirstVisit();
    }
    const l = t.engine.link;
    if (firstVisitShown.phase === 'visiting' && l.phase !== 'ended' && l.phase !== 'none' && l.phase !== 'up') {
      if (firstVisitShown.detail !== l.phase) {
        firstVisitShown = { ...firstVisitShown, detail: l.phase };
        tellShell();
      }
    }
    if (l.phase === 'up') {
      clearInterval(look);
      return closeFirstVisit();
    }
    if (l.phase === 'ended') {
      clearInterval(look);
      // The box would not take it: asked again, here, and the tab that was opened for it goes with it.
      if (l.cause === 'sign-in-failed' || l.cause === 'asked-something-else') {
        if (made) closeTab(t.id);
        firstVisitShown = { ...firstVisitShown, phase: 'asking', error: l.cause === 'asked-something-else' ? 'asked-something-else' : 'sign-in-failed', detail: '' };
      } else {
        firstVisitShown = { ...firstVisitShown, phase: 'failed', error: (LINK_CAUSES as readonly string[]).includes(l.cause) ? l.cause : 'protocol', detail: l.detail.slice(0, 200) };
      }
      return tellShell();
    }
  }, 120);
}
// Space to leave on the disk beyond the file itself, so a download cannot be the thing that fills it.
const spareOnDisk = 64 * 1024 * 1024;
type Coming = { tab: number; into: string; name: string; why: string };
const coming = new Map<string, Coming>(); // per tab and ask: what main knows that the engine does not

// A link that is gone takes every transfer on it with it. The engine's last word is often a page saying how
// far it had got, because the link died under it rather than it deciding anything, so without this the
// strip kept a line with a speed and a time left for ever, its Stop did nothing, what was queued behind it
// never moved, and the name it had been given was never free again. Every one of them is ended here, with
// the link's own cause, and what had already arrived is written down so the next try takes it up.
// Whether this tab can still carry a transfer at all: an engine that is gone, or a link that has ended,
// carries nothing more. Both are watched, because an engine killed outright never reports a link ending.
function transfersEndWithTheLink(t: Tab): void {
  const gone = t.engine.state === 'gone';
  const ended = t.engine.link.phase === 'ended' && t.engine.link.cause !== '';
  if (!gone && !ended) return;
  endEveryTransfer(t, ended ? t.engine.link.cause : t.engine.cause || 'the engine is gone');
}

function endEveryTransfer(t: Tab, cause: string): void {
  for (const [key, c] of [...coming]) {
    if (c.tab !== t.id) continue;
    const ask = Number(key.slice(key.indexOf(':') + 1));
    coming.delete(key);
    const was = comingBroke.get(key);
    comingBroke.delete(key);
    if (was) broke.set(was.key, { size: was.size, mtime: was.mtime });
    if (tabs.get(t.id) === t) sendTo(t.view, CH.tabFilePage, { id: ask, done: true, error: 'link-gone', detail: cause });
  }
  for (const [key, send] of [...sendingNow]) {
    if (!key.startsWith(`${t.id}:`)) continue;
    const ask = Number(key.slice(key.indexOf(':') + 1));
    sendingNow.delete(key);
    void send;
    if (ask > 0 && tabs.get(t.id) === t) sendTo(t.view, CH.tabFilePage, { id: ask, done: true, error: 'link-gone', detail: cause });
  }
  // Nothing more of this tab's queue is sent: the link it would have gone on is gone.
  const queued = queuedToSend.get(t.id);
  if (queued && queued.paths.length > 0) {
    queuedToSend.set(t.id, { ...queued, paths: [] });
    if (tabs.get(t.id) === t) sendTo(t.view, CH.tabFilePage, { id: 0, waiting: 0 });
  }
}
const comingBroke = new Map<string, { key: string; size: number; mtime: number }>(); // what to write down if it breaks
// Transfers main has taken in and not yet given to an engine: the stat for a download, the chooser for a send.
// A stop that arrives in that gap lands here, and is seen before anything starts.
const settling = new Set<string>();
const stopWanted = (tab: Tab, id: number): boolean => {
  const key = comingKey(tab.id, id);
  const wanted = settling.has(`stop:${key}`);
  settling.delete(`stop:${key}`);
  settling.delete(key);
  return wanted;
};
// And once a transfer is really under way, a stop that was written down a moment before it started is still
// its own: it is given to the engine, which is the only thing that can end a transfer that has begun.
const passOnAnyStop = (tab: Tab, id: number): void => {
  if (!settling.has(`stop:${comingKey(tab.id, id)}`)) return;
  settling.delete(`stop:${comingKey(tab.id, id)}`);
  tab.engine.askFiles({ id, do: 'cancel', path: '' });
};
const comingKey = (tab: number, id: number): string => `${tab}:${id}`;

// Where a download lands is asked, every time, as the app this replaces asks it: a folder chooser, standing
// in the folder the last download went to. Berth sent files into a folder of its own choosing and said so
// afterwards, which is the app deciding something that is his to decide.
//
// Asked once for a run of files and not once per file: five files chosen and brought over is one question.
// The first download opens the chooser and every download that arrives while it is open takes the same
// answer, and so does one that starts while the run is still going. No timer decides this: the asks of one
// press arrive in order and all but the first find the question already open.
let askedWhereToLand = 0; // how many times a download has asked, for the lab to read
let labChoosesDownloadFolder: (() => string | undefined) | null = null;
const landingFolder = new Map<number, string>(); // tab -> the folder this run of downloads is landing in
const choosingLanding = new Map<number, Promise<string>>();
const downloadsGoing = new Map<number, number>();
// Berth's own chooser (F6). One question on screen at a time: a second one asked meanwhile (two tabs
// downloading at once) waits its turn rather than being drawn over the first.
let landAsk: LandAsk | null = null;
let landTurn: Promise<unknown> = Promise.resolve();
let labLand: LandIO | null = null; // the lab's own folders, so a probe chooses among folders it made
function askLand(purpose: 'download' | 'settings', title: string): Promise<{ folder: string; always: boolean } | undefined> {
  const turn = landTurn.then(async () => {
    if (!win || !gate?.unlocked) return undefined;
    const io = labLand ?? pcLand((n) => app.getPath(n));
    landAsk = await openLand(io, downloadsInto(), purpose, title, tellShell);
    stack();
    tellShell();
    try {
      return await landAsk.answer;
    } finally {
      landAsk = null;
      stack();
      tellShell();
    }
  });
  landTurn = turn.catch(() => undefined);
  return turn;
}

async function folderForDownload(tab: Tab, what = ''): Promise<string> {
  const open = choosingLanding.get(tab.id);
  if (open) return open;
  const already = landingFolder.get(tab.id);
  if (already !== undefined && (downloadsGoing.get(tab.id) ?? 0) > 1) return already;
  const asking = (async (): Promise<string> => {
    if (!win || !gate?.unlocked) return '';
    // "Always download here": nothing is asked while that folder is still one Berth can write into. A folder
    // gone since (a drive unplugged) is asked about, with the reason, rather than written somewhere else.
    const keep = boxes?.settings;
    if (keep?.downloadsAlways && keep.downloads !== '' && !labChoosesDownloadFolder) {
      if ((await stat(keep.downloads).then((f) => f.isDirectory(), () => false)) && (await canWriteHere(keep.downloads))) {
        landingFolder.set(tab.id, keep.downloads);
        return keep.downloads;
      }
      says('Download folder gone: choose another', true);
    }
    askedWhereToLand++;
    let picked: string | undefined;
    // The lab cannot answer the system's own chooser, so the self-test answers this one here. It is its own
    // answer and not the Settings chooser's, so a probe can tell which of the two was opened.
    if (labChoosesDownloadFolder) picked = labChoosesDownloadFolder();
    else {
      const answer = await askLand('download', `Where should ${what !== '' && (downloadsGoing.get(tab.id) ?? 0) <= 1 ? what : 'these'} land?`);
      picked = answer?.folder;
      // One write: the folder and the tick go together, so the list never holds one without the other.
      if (answer?.always) {
        landingFolder.set(tab.id, answer.folder);
        void boxes?.setSettings({ downloads: answer.folder, downloadsAlways: true }).then(tellShell);
        return answer.folder;
      }
    }
    if (picked === undefined || picked === '') return '';
    landingFolder.set(tab.id, picked);
    // Where it last put one. The chooser stands there next time, and the Settings folder is that same
    // value, so the two can never say different things about where a download goes.
    if (picked !== (boxes?.settings.downloads ?? '')) void boxes?.setSettings({ downloads: picked });
    return picked;
  })();
  choosingLanding.set(tab.id, asking);
  try {
    return await asking;
  } finally {
    choosingLanding.delete(tab.id);
  }
}
// A whole folder off the box. His ask, 2026-11-25: Download was offered on a file and refused on a folder,
// which is a gap against MobaXterm and not a decision anybody made.
//
// The walk happens here rather than on the box, because nothing in Berth is ever typed into a shell (plan
// B2.5), so there is no tar and no find: the folder is listed, one listing at a time, the way the pane
// lists it.
const shortName = (n: string): string => (n.length <= 28 ? n : `${n.slice(0, 25)}...`);
const FOLDER_FILES_MAX = 5000;
const FOLDER_DEPTH_MAX = 24;

type FolderWalk = {
  dirs: string[]; // relative, parents before children
  files: { path: string; rel: string; size: number }[];
  skipped: string[];
  tooMany: boolean;
  tooDeep: boolean;
  error: string;
};

// Depth and count are capped, and a cap that is hit refuses the whole thing rather than quietly bringing
// part of it: half a folder that says it is a folder is worse than a refusal he can read.
async function walkTheFolder(tab: Tab, remote: string, rel: string, out: FolderWalk, depth: number): Promise<void> {
  if (out.tooMany || out.tooDeep || out.error !== '') return;
  if (depth > FOLDER_DEPTH_MAX) {
    out.tooDeep = true;
    return;
  }
  const here = await askRows(tab, remote);
  if (here.error !== '') {
    out.error = here.error;
    return;
  }
  for (const r of here.rows) {
    if (r.name === '.' || r.name === '..') continue;
    const path = `${remote.replace(/\/+$/, '')}/${r.name}`;
    const under = rel === '' ? r.name : `${rel}/${r.name}`;
    if (r.kind === 'folder') {
      out.dirs.push(under);
      await walkTheFolder(tab, path, under, out, depth + 1);
      if (out.tooMany || out.tooDeep || out.error !== '') return;
      continue;
    }
    if (r.kind !== 'file') {
      // A link, a socket, a device. Following a link is how a download of one folder becomes a download of
      // the whole box, and the rest cannot be copied at all. Each one is named at the end.
      out.skipped.push(under);
      continue;
    }
    if (out.files.length >= FOLDER_FILES_MAX) {
      out.tooMany = true;
      return;
    }
    out.files.push({ path, rel: under, size: r.size });
  }
}

async function bringFolder(tab: Tab, id: number, remote: string, into: string): Promise<void> {
  const say = (error: string): void => sendTo(tab.view, CH.tabFilePage, { id, done: true, error });
  const tell = (note: string): void => sendTo(tab.view, CH.tabFilePage, { id, note, folder: true });
  const asked = remote.replace(/\/+$/, '').split('/').pop() ?? '';
  const landed = safeName(asked);
  let taken: string[] = [];
  try {
    taken = await readdir(into);
  } catch {
    return say('pc-denied');
  }
  const top = freeName(landed.name, taken);
  tell(`Looking through ${shortName(asked)} on the box`);
  const walk: FolderWalk = { dirs: [], files: [], skipped: [], tooMany: false, tooDeep: false, error: '' };
  await walkTheFolder(tab, remote, '', walk, 0);
  if (stopWanted(tab, id)) return say('stopped');
  if (walk.error !== '') return say(walk.error);
  if (walk.tooDeep) return say('folder-too-deep');
  if (walk.tooMany) return say('folder-too-many');
  const bytes = walk.files.reduce((n, f) => n + f.size, 0);
  if (!(await roomFor(into, bytes))) return say('pc-full');
  if (tabs.get(tab.id) !== tab) return;
  // The tree first, so a file never lands in a folder that is not there. Made under one new folder of its
  // own, so nothing already in his download folder is written over.
  try {
    await mkdir(path.join(into, top), { recursive: true });
    for (const d of walk.dirs) await mkdir(path.join(into, top, ...d.split('/').map((part) => safeName(part).name)), { recursive: true });
  } catch {
    return say('pc-denied');
  }
  let at = 0;
  let got = 0;
  const failed: string[] = [];
  for (const f of walk.files) {
    if (stopWanted(tab, id)) return say('stopped');
    if (tabs.get(tab.id) !== tab) return;
    at++;
    const parts = f.rel.split('/').map((part) => safeName(part).name);
    const name = parts.pop() ?? '';
    const where = path.join(into, top, ...parts);
    tell(`${shortName(asked)}: ${at} of ${walk.files.length}, ${shortName(name)}`);
    const went = await getOneInto(tab, f.path, where, name, () => undefined);
    if (went !== '') {
      failed.push(f.rel);
      // A link that has gone takes the whole folder with it: carrying on would ask a dead link five
      // thousand times and say nothing useful at the end of it.
      if (went === 'no-link' || went === 'stopped') return say(went);
      continue;
    }
    got++;
  }
  const notes = [
    `${got} of ${walk.files.length} files into ${top}`,
    walk.skipped.length > 0 ? `${walk.skipped.length} left behind (${walk.skipped.slice(0, 3).map(shortName).join(', ')}${walk.skipped.length > 3 ? ' and more' : ''}): a link or not a plain file` : '',
    failed.length > 0 ? `${failed.length} could not be read` : '',
  ].filter((x) => x !== '');
  tell(notes.join('; '));
  sendTo(tab.view, CH.tabFilePage, { id, done: true, folder: true, note: notes.join('; '), error: failed.length > 0 ? 'folder-part' : '' });
}

async function bringOver(tab: Tab, id: number, remote: string): Promise<void> {
  downloadsGoing.set(tab.id, (downloadsGoing.get(tab.id) ?? 0) + 1);
  try {
    await bringOverInto(tab, id, remote);
  } finally {
    const left = (downloadsGoing.get(tab.id) ?? 1) - 1;
    if (left <= 0) {
      downloadsGoing.delete(tab.id);
      landingFolder.delete(tab.id);
    } else downloadsGoing.set(tab.id, left);
  }
}
async function bringOverInto(tab: Tab, id: number, remote: string): Promise<void> {
  const into = await folderForDownload(tab, path.posix.basename(remote));
  if (into === '') {
    stopWanted(tab, id);
    return sendTo(tab.view, CH.tabFilePage, { id, done: true, error: 'stopped' });
  }
  const say = (error: string): void => sendTo(tab.view, CH.tabFilePage, { id, done: true, error });
  try {
    await mkdir(into, { recursive: true });
  } catch {
    stopWanted(tab, id);
    return say('pc-denied');
  }
  // How big the box says it is, before anything is opened on the PC. The room has to be settled first: a check
  // made while the file is already arriving is a race, and on a small file the file wins and lands on a disk
  // that was supposed to have refused it.
  const at = await askTheBox(tab, { do: 'stat', path: remote });
  if (at.error !== '') {
    stopWanted(tab, id);
    return say(at.error);
  }
  // A folder goes down its own road, and which road is decided by what the box said it is rather than by
  // what the page asked for: a view is judged as if it were the attacker (plan B2.7).
  if (at.attrs?.kind === 'folder') return bringFolder(tab, id, remote, into);
  const size = at.attrs?.size ?? 0;
  const mtime = at.attrs?.mtime ?? 0;
  const key = brokeKey('in', tab.box?.id ?? '', remote);
  const had = broke.get(key);
  const resume = had !== undefined && had.size === size && had.mtime === mtime;
  const room = await roomFor(into, size);
  if (stopWanted(tab, id)) return say('stopped');
  if (!room) return say('pc-full');
  if (tabs.get(tab.id) !== tab) return;
  // The box's own name for the file, which is everything after the last separator, turned into one name this
  // PC can hold, and then into one nothing in the folder is already using.
  const asked = remote.split('/').pop() ?? '';
  const landed = safeName(asked);
  let taken: string[] = [];
  try {
    taken = await readdir(into);
  } catch {
    return say('pc-denied');
  }
  // What is in the folder now, and what is already on its way into it. Without the second, two tabs pulling
  // a file of the same name from two different boxes at the same moment were both given that one name: they
  // then shared one half-written file, and one tab was told "checked" over bytes that had come from the
  // other box. A name is taken the moment it is handed out, not when the file lands.
  const onTheWay = [...coming.values()].filter((c) => c.into === into).map((c) => c.name);
  const name = freeName(landed.name, [...taken, ...onTheWay]);
  const why = [landed.changed ? landed.why : '', name !== landed.name ? 'a file of that name was already here' : ''].filter((x) => x !== '').join(', ');
  if (tabs.get(tab.id) !== tab) return;
  coming.set(comingKey(tab.id, id), { tab: tab.id, into, name, why });
  comingBroke.set(comingKey(tab.id, id), { key, size, mtime });
  if (!tab.engine.askFiles(resume ? { id, do: 'get', path: remote, into, name, resume: true } : { id, do: 'get', path: remote, into, name })) {
    coming.delete(comingKey(tab.id, id));
    say('no-link');
  }
  settling.delete(comingKey(tab.id, id));
  passOnAnyStop(tab, id);
}

// ---- Uploads: what main decides (plan B4.3) ----
// Which file on the PC goes to a box is never a view's to say. The view names the folder on its own box; the
// file itself comes from the system's own chooser, which only a person can answer, and main hands the engine
// the whole path. A view cannot open the chooser twice over, and a tab that has gone takes its ask with it.
let choosing = false;
// The lab cannot press a button in the system's own chooser, so the self-test answers it here instead. Nothing
// but the self-test sets this, and it only exists where the self-test does.
let labChoosesAFile: (() => string | string[] | undefined) | null = null;
// What a tab still has to send, in the order it was chosen, and the folder it is going to. One at a time: a
// box asked for sixty files at once is a box that answers none of them quickly, and a strip with sixty lines
// in it says less than a strip with one line and a count.
const queuedToSend = new Map<number, { paths: string[]; folder: string }>();
// The most sends that were ever in flight at one time, per tab, since the lab last asked. One at a time is a
// rule main keeps, so it is counted where it is kept: sampling the strip for it catches the overlap only
// when a poll happens to land in it, and a check that fails by luck is worth as little as one that cannot.
let mostSendingAtOnce = 0;
// Sends main began itself, out of a queue, take numbers from a range of their own: above anything a view will
// ask for, and apart from main's own invisible asks, so neither can ever be taken for the other.
const QUEUED_ASKS_FROM = 2_000_000;
let queuedAskNext = QUEUED_ASKS_FROM;

async function sendOver(tab: Tab, id: number, folder: string): Promise<void> {
  const say = (error: string): void => sendTo(tab.view, CH.tabFilePage, { id, done: true, error });
  if (!win || !gate?.unlocked || choosing) {
    stopWanted(tab, id);
    return say('not-now');
  }
  choosing = true;
  let chosen: string[] = [];
  try {
    if (labChoosesAFile) {
      const said = labChoosesAFile();
      chosen = said === undefined ? [] : typeof said === 'string' ? [said] : said;
    }
    else {
      const picked = await dialog.showOpenDialog(win, { title: `Files to send to ${tab.box?.name ?? 'the box'}`, buttonLabel: 'Send', properties: ['openFile', 'multiSelections', 'dontAddToRecent'] });
      chosen = picked.canceled ? [] : picked.filePaths;
    }
  } finally {
    choosing = false;
  }
  if (stopWanted(tab, id)) return say('stopped');
  await sendThese(tab, id, folder, chosen);
}

// Files on their way to a box, however they were named: chosen in the system's own chooser, or dragged in
// from Windows and resolved by this tab's preload. Both arrive here with paths main is holding, and from
// here on there is one road.
async function sendThese(tab: Tab, id: number, folder: string, chosen: string[]): Promise<void> {
  const say = (error: string): void => sendTo(tab.view, CH.tabFilePage, { id, done: true, error });
  if (stopWanted(tab, id)) return say('stopped');
  if (chosen.length === 0) return say('nothing-chosen');
  if (tabs.get(tab.id) !== tab) return;
  replaceBatch.delete(tab.id);
  // F7. More than one file: the folder is listed once, before anything moves, so every name that is already
  // there is known up front and he is asked about all of them together. A question per file cannot do this,
  // because each clash is only met as its turn comes and the count is never known.
  //
  // One file is left exactly as it was. Its clash is met at the engine and asked about there, which is
  // already one question, and a listing before every single send would be a round trip on the common path
  // bought for nothing.
  if (chosen.length > 1) {
    const already = await clashingNames(tab, folder, chosen);
    if (tabs.get(tab.id) !== tab) return;
    if (stopWanted(tab, id)) return say('stopped');
    if (already.length > 0) {
      const replace = await askAboutReplacingMany(tab, folder, already, chosen.length);
      if (tabs.get(tab.id) !== tab) return;
      if (replace === null) return say('stopped'); // he cancelled: nothing of this send moves
      replaceBatch.set(tab.id, { names: new Set(already), replace });
    }
  }
  // The first of them goes now; the rest wait their turn, in the order they were chosen, and each begins as
  // the one before it ends. Anything past what one chooser may hand over is left, and the strip says so
  // rather than quietly dropping it (NOTHING fails silently).
  const rest = chosen.slice(1, MOST_AT_ONCE);
  const left = chosen.length - 1 - rest.length;
  if (rest.length > 0) queuedToSend.set(tab.id, { paths: rest, folder });
  if (rest.length > 0 || left > 0) sendTo(tab.view, CH.tabFilePage, { id, waiting: rest.length, tooMany: left });
  settling.delete(comingKey(tab.id, id));
  await startSend(tab, id, folder, chosen[0]!);
}

// One file on its way to a box: what main knows, and what the engine is told. The file a person chose first
// comes through here, and so does each one that was waiting behind it.
async function startSend(tab: Tab, id: number, folder: string, from: string): Promise<void> {
  // A send that ends here, rather than at the engine, still has to move the queue on, or one file that could
  // not be opened would leave everything chosen behind it waiting for an end that never comes. It is moved on
  // after this turn, not inside it, so sixty files that all fail at once do not stack sixty calls deep.
  const say = (error: string): void => {
    sendTo(tab.view, CH.tabFilePage, { id, done: true, error });
    setImmediate(() => nextQueued(tab));
  };
  // The name it will have on the box is the name it has here, and nothing of the path it came from.
  const name = path.basename(from);
  // F7. This batch was asked about once, and this is one of the names he answered for.
  const batch = replaceBatch.get(tab.id);
  const answered = batch?.names.has(name) === true;
  if (answered && batch !== undefined && !batch.replace) {
    says('');
    tellShell();
    return say('kept');
  }
  // The view is told that name, and only the name: it has a line of its own for this file from the moment
  // the chooser is answered, and a person watching sees what is going rather than "a file from the PC".
  sendTo(tab.view, CH.tabFilePage, { id, alsoSending: name });
  sendingNow.set(comingKey(tab.id, id), { tab: tab.id, id, from, name, folder });
  mostSendingAtOnce = Math.max(mostSendingAtOnce, [...sendingNow.values()].filter((v) => v.tab === tab.id).length);
  // A send that broke part way is taken up where it stopped, if the file on this PC is still the one those
  // bytes came from. What is checked at the end still covers the whole file.
  let was: { size: number; mtime: number } = { size: 0, mtime: 0 };
  try {
    const f = await stat(from);
    was = { size: f.size, mtime: Math.floor(f.mtimeMs / 1000) };
  } catch {
    sendingNow.delete(comingKey(tab.id, id));
    return say('failed');
  }
  const key = brokeKey('out', tab.box?.id ?? '', `${folder}/${name}`);
  const had = broke.get(key);
  const resume = had !== undefined && had.size === was.size && had.mtime === was.mtime;
  comingBroke.set(comingKey(tab.id, id), { key, size: was.size, mtime: was.mtime });
  const put = answered && batch !== undefined && batch.replace
    ? { id, do: 'put' as const, path: folder, name, from, replace: true }
    : resume ? { id, do: 'put' as const, path: folder, name, from, resume: true }
    : { id, do: 'put' as const, path: folder, name, from };
  if (!tab.engine.askFiles(put)) {
    sendingNow.delete(comingKey(tab.id, id));
    say('no-link');
  }
  passOnAnyStop(tab, id);
}

// The next file of a queue, once the one before it has ended, however it ended: a queue that stops at the
// first refusal would leave a person watching a strip that says nothing is happening. It is given a number of
// main's own, and the view is told the name so it has a line for it before any bytes move.
function nextQueued(tab: Tab): void {
  const queue = queuedToSend.get(tab.id);
  if (!queue) return;
  const from = queue.paths.shift();
  if (from === undefined || queue.paths.length === 0) queuedToSend.delete(tab.id);
  // The batch's answer belongs to that batch and dies with it, so the next send asks for itself.
  if (from === undefined) { replaceBatch.delete(tab.id); return; }
  if (tabs.get(tab.id) !== tab || tab.engine.state !== 'ready') {
    queuedToSend.delete(tab.id);
    return;
  }
  const id = ++queuedAskNext;
  sendTo(tab.view, CH.tabFilePage, { id, waiting: queue.paths.length });
  void startSend(tab, id, queue.folder, from);
}

// Main's own asks on a tab's file channel, which no view sees. They take numbers from a range of their own,
// above anything a view will reach, and their answers are taken here rather than passed on.
const MAIN_ASKS_FROM = 1_000_000;
let mainAskNext = MAIN_ASKS_FROM;
const mainAsks = new Map<string, (p: Record<string, unknown>) => void>();

// Everything in one folder, in the box's own words. Like askTheBox below, but it keeps the rows: a listing
// arrives in pages and the answer is all of them, not the last one.
function askRows(tab: Tab, path: string): Promise<{ error: string; rows: FileRow[] }> {
  return new Promise((settle) => {
    const ask = ++mainAskNext;
    const key = comingKey(tab.id, ask);
    const rows: FileRow[] = [];
    const done = setTimeout(() => {
      mainAsks.delete(key);
      settle({ error: 'no-answer', rows: [] });
    }, 60_000);
    mainAsks.set(key, (p) => {
      const got = p['rows'];
      if (Array.isArray(got)) for (const r of got as FileRow[]) rows.push(r);
      if (p['done'] !== true) return;
      clearTimeout(done);
      mainAsks.delete(key);
      settle({ error: typeof p['error'] === 'string' ? p['error'] : '', rows });
    });
    if (!tab.engine.askFiles({ id: ask, do: 'list', path })) {
      clearTimeout(done);
      mainAsks.delete(key);
      settle({ error: 'no-link', rows: [] });
    }
  });
}

// One file off the box into a folder on this PC, waited for. The per-file download that his press starts
// reports to the tab's own view and is not waited on by anybody; a folder has to go one file at a time and
// know when each is done, so this one carries main's own ask and settles on it. No thirty-second cap: a
// file is as long as it is, and the only things that end it early are the link going and his Cancel.
function getOneInto(tab: Tab, remote: string, into: string, name: string, onBytes: (so: number) => void): Promise<string> {
  return new Promise((settle) => {
    const ask = ++mainAskNext;
    const key = comingKey(tab.id, ask);
    mainAsks.set(key, (p) => {
      const so = p['so'];
      if (typeof so === 'number') onBytes(so);
      if (p['done'] !== true) return;
      mainAsks.delete(key);
      settle(typeof p['error'] === 'string' ? p['error'] : '');
    });
    if (!tab.engine.askFiles({ id: ask, do: 'get', path: remote, into, name })) {
      mainAsks.delete(key);
      settle('no-link');
    }
  });
}

function askTheBox(tab: Tab, what: { do: string; path: string }): Promise<{ error: string; attrs?: { size: number; kind: string; mtime: number } }> {
  return new Promise((settle) => {
    const ask = ++mainAskNext;
    const key = comingKey(tab.id, ask);
    let attrs: { size: number; kind: string; mtime: number } | undefined;
    const done = setTimeout(() => {
      mainAsks.delete(key);
      settle({ error: 'no-answer' });
    }, 30_000);
    mainAsks.set(key, (p) => {
      const a = p['attrs'] as { size?: number; kind?: string; mtime?: number } | undefined;
      if (a && typeof a.size === 'number') attrs = { size: a.size, kind: String(a.kind ?? ''), mtime: typeof a.mtime === 'number' ? a.mtime : 0 };
      if (p['done'] !== true) return;
      clearTimeout(done);
      mainAsks.delete(key);
      const error = typeof p['error'] === 'string' ? p['error'] : '';
      settle(attrs ? { error, attrs } : { error });
    });
    if (!tab.engine.askFiles({ id: ask, do: what.do, path: what.path })) {
      clearTimeout(done);
      mainAsks.delete(key);
      settle({ error: 'no-link' });
    }
  });
}

// A file is already where one is being sent. Berth asks first, with both files in front of the person, and
// nothing on the box is touched until the answer comes back (BUILD-RULES 2.20). One question at a time: the
// window has one person at it.
let replaceAsked: ReplaceAsked | null = null;

// The batch question, F7. One send, every name of it that is already on the box, asked once before any of
// them moves. What he answers is kept for the rest of that send, so nothing asks again.
let replaceManyAsked: ReplaceManyAsked | null = null;
let answerReplaceMany: ((replace: boolean | null) => void) | null = null;
const replaceBatch = new Map<number, { names: Set<string>; replace: boolean }>();
type Sending = { tab: number; id: number; from: string; name: string; folder: string };
const sendingNow = new Map<string, Sending>();

function askAboutReplacing(mine: Sending, there: FileRow, sendingBytes: number): void {
  const tab = tabs.get(mine.tab);
  if (!tab) return;
  replaceAsked = { tab: mine.tab, box: tab.box?.name ?? '', folder: mine.folder, name: mine.name, bytes: there.size, changed: there.mtime, sendingBytes };
  // The tab is told its send is waiting on a question, so its own strip says that rather than a transfer that
  // seems to have stopped at nothing.
  sendTo(tab.view, CH.tabFilePage, { id: mine.id, asking: mine.name });
  stack();
  tellShell();
}

// The answer. Replace sends the same file again, saying this time that it may go in over what is there; Keep
// it leaves the box exactly as it was and tells the window so, rather than leaving the strip waiting.
// Which of the chosen names are already in the folder. The listing is the box's own; a folder that cannot
// be listed answers nothing, and the send goes on exactly as it did before F7, meeting each clash at the
// engine. A question Berth cannot answer truthfully is not asked.
async function clashingNames(tab: Tab, folder: string, chosen: string[]): Promise<string[]> {
  const there = await askRows(tab, folder);
  if (there.error !== '') return [];
  const have = new Set(there.rows.filter((r) => r.kind !== 'folder').map((r) => r.name));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of chosen.slice(0, MOST_AT_ONCE)) {
    const name = path.basename(p);
    if (have.has(name) && !seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}

// The batch question itself. It waits for his answer: true replaces every one of them, false keeps every one
// of them and sends the rest, null is Cancel and stops the whole send before a byte moves.
function askAboutReplacingMany(tab: Tab, folder: string, names: string[], sending: number): Promise<boolean | null> {
  return new Promise((settle) => {
    replaceManyAsked = { tab: tab.id, box: tab.box?.name ?? '', folder, names, sending };
    answerReplaceMany = (replace) => {
      answerReplaceMany = null;
      replaceManyAsked = null;
      stack();
      tellShell();
      settle(replace);
    };
    stack();
    tellShell();
  });
}

function answerReplacing(replace: boolean): void {
  const asked = replaceAsked;
  replaceAsked = null;
  stack();
  if (!asked) return tellShell();
  const mine = sendingNow.get(comingKey(asked.tab, 0));
  const tab = tabs.get(asked.tab);
  sendingNow.delete(comingKey(asked.tab, 0));
  if (!tab || !mine) return tellShell();
  sendingNow.delete(comingKey(asked.tab, mine.id));
  sendTo(tab.view, CH.tabFilePage, { id: mine.id, asking: '' });
  if (!replace) {
    says('');
    sendTo(tab.view, CH.tabFilePage, { id: mine.id, done: true, error: 'kept' });
    setImmediate(() => nextQueued(tab)); // whatever was chosen behind it still goes
    return tellShell();
  }
  says('');
  sendingNow.set(comingKey(asked.tab, mine.id), mine);
  if (!tab.engine.askFiles({ id: mine.id, do: 'put', path: mine.folder, name: mine.name, from: mine.from, replace: true })) {
    sendTo(tab.view, CH.tabFilePage, { id: mine.id, done: true, error: 'no-link' });
    setImmediate(() => nextQueued(tab));
  }
  tellShell();
}

// Transfers that broke part way, so the next try can take one up where it stopped rather than start again.
// What is remembered is which file, at which end, and what it was when it broke: a file that has changed since
// is not the file those bytes came from, so that one starts again. Whatever happens, the hash at the end
// covers the whole file, so a wrong guess here cannot deliver a wrong file, only waste a transfer.
type Broke = { size: number; mtime: number };
const broke = new Map<string, Broke>();
const brokeKey = (way: string, box: string, where: string): string => `${way}:${box}:${where}`;
// The ways a transfer can end with bytes worth keeping. Anything else either wrote nothing or wrote something
// known to be wrong, and the engine has already taken its half-written file away.
const WORTH_TAKING_UP = new Set(['no-answer', 'no-link', 'failed', 'denied']);

// Where downloads land is his to choose, and the choosing is the system's own: a view may ask for the chooser
// and may never name a folder (plan B2.7). The folder is checked for being one, and for being somewhere this
// app can really write, before it is saved: a setting that is wrong is found here and not at the first
// download, when a file is already half across the network.
let choosingDownloads = false;
async function pickDownloads(): Promise<void> {
  if (!win || !gate?.unlocked || choosingDownloads) return;
  choosingDownloads = true;
  let picked: string | undefined;
  try {
    if (labChoosesAFolder) picked = labChoosesAFolder();
    else {
      // Berth's own chooser, the same one a download asks with (F6): one look for one question.
      picked = (await askLand('settings', 'Where downloads land'))?.folder;
    }
  } finally {
    choosingDownloads = false;
  }
  if (picked === undefined) {
    says('No folder chosen', true);
    return tellShell();
  }
  try {
    const f = await stat(picked);
    if (!f.isDirectory()) throw new Error('not a folder');
    // Written to, not asked about. Windows answers "yes, writable" for a folder it will then refuse, because
    // what it reports there is the read-only flag and not the rights that really decide; the only answer
    // that is true on both is to write something and take it away again. It is a few bytes, once, at the
    // moment he picks the folder, and it is better than finding out with a file half across the network.
    const proof = path.join(picked, `.berth-can-write-${randomBytes(6).toString('hex')}`);
    await writeFile(proof, '');
    await rm(proof, { force: true });
  } catch {
    says('That folder cannot be written to', true);
    return tellShell();
  }
  const saved = await boxes?.setSettings({ downloads: picked });
  says(saved?.ok === false ? `Not saved: ${saved.error}` : '', saved?.ok === false);
  tellShell();
}
// The lab cannot answer the system's own chooser, so the self-test answers it here instead.
let labChoosesAFolder: (() => string | undefined) | null = null;

// ---- Fetching a small file so it can be dragged (plan B4.5) ----
// A file on a box cannot be dragged into anything until it is on this PC, because Windows takes hold of a
// file and not of an idea of one. So a press on a small file fetches it, into a folder of Berth's own that
// nothing else writes to and that is emptied at every start and when a tab closes. It is a copy for carrying,
// not a download: it never goes near his download folder.
const grabRoot = (): string => (LAB_PROFILE ? path.join(LAB_PROFILE, 'carry') : path.join(os.tmpdir(), `berth-carry-${process.pid}-${randomBytes(6).toString('hex')}`));
const carryIn = grabRoot();
// Every start begins with an empty one: a copy left behind by a run that ended badly is not carried forward.
// It is emptied without blocking (B8.1: main never waits on the disk), and anything that would write into it
// waits for that to have happened, so a fetch can never land in a folder that is about to be removed.
const carryCleared = rm(carryIn, { recursive: true, force: true }).catch(() => undefined);
const grabbing = new Set<string>(); // asks that are fetching a file to carry, so one press does not start two

async function grabOver(tab: Tab, id: number, remote: string): Promise<void> {
  const say = (error: string): void => sendTo(tab.view, CH.tabFilePage, { id, done: true, error, carrying: true });
  const key = comingKey(tab.id, id);
  // Its own folder for this one ask, so two files of the same name never meet and nothing has to be renamed.
  const into = path.join(carryIn, String(tab.id), String(id));
  await carryCleared;
  const at = await askTheBox(tab, { do: 'stat', path: remote });
  if (at.error !== '') {
    grabbing.delete(key);
    return say(at.error);
  }
  if ((at.attrs?.size ?? 0) > GRAB_MAX) {
    grabbing.delete(key);
    return say('too-big-to-carry');
  }
  try {
    await mkdir(into, { recursive: true });
  } catch {
    grabbing.delete(key);
    return say('pc-denied');
  }
  if (tabs.get(tab.id) !== tab) return;
  const name = safeName(remote.split('/').pop() ?? '').name;
  carrying.set(key, { into, name });
  if (!tab.engine.askFiles({ id, do: 'get', path: remote, into, name })) {
    carrying.delete(key);
    grabbing.delete(key);
    say('no-link');
  }
}
// What each carrying ask is fetching, and where: main's own knowledge, as with a download (B4.2).
const carrying = new Map<string, { into: string; name: string }>();

// ---- Dragging a file out of the window (plan B4.5) ----
// What a tab may drag out: files its own engine brought over, by the number of the ask that brought each.
// A view names a number and never a path, so a view that has been taken over can drag out nothing it was not
// given, and nothing of another tab's (B2.7).
const draggable = new Map<string, string>();
// The lab cannot take hold of a real drag, so it watches what main handed to the system instead. Nothing but
// the self-test sets this.
let labWatchesDrags: ((file: string) => void | Promise<void>) | null = null;
// What the hand appears to be holding while a drag is in the air. Windows draws the icon it is given and
// nothing else, and `normal` is 32 pixels: a stamp, on a 1366-wide laptop, for a gesture that is supposed
// to feel like picking something up. His words, 2026-11-23: "it still feel the coursur very small to hold
// a file, its very awkward and weird." It is asked for at the largest Windows keeps and then drawn at
// twice that, which is the size the rest of this window's own glyphs are read at.
const DRAG_ICON = 96;
let lastDragIcon = 0;
async function dragIconFor(file: string): Promise<Electron.NativeImage> {
  const got = await app.getFileIcon(file, { size: 'large' }).catch(() => nativeImage.createEmpty());
  // A system that gives nothing back leaves the hand holding nothing at all, which is worse than the
  // stamp it held before. So there is always a picture: the box's own icon where Windows has one, and a
  // plain page of this app's own drawing where it does not.
  const big = (got.isEmpty() ? plainPage() : got).resize({ width: DRAG_ICON, height: DRAG_ICON, quality: 'best' });
  lastDragIcon = big.getSize().width;
  return big;
}

// A page, drawn into raw pixels rather than loaded from a file, because this is the one picture that must
// exist even where nothing on the machine will give us one. Not a design: a shape to hold.
function plainPage(): Electron.NativeImage {
  const n = 64;
  const px = Buffer.alloc(n * n * 4); // BGRA, transparent where nothing is written
  const edge = 6;
  const fold = 20;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const inside = x >= edge && x < n - edge && y >= 4 && y < n - 4;
      if (!inside) continue;
      const cut = x > n - edge - fold && y < 4 + fold && x - (n - edge - fold) > 4 + fold - y;
      if (cut) continue;
      const line = x === edge || x === n - edge - 1 || y === 4 || y === n - 5;
      const at = (y * n + x) * 4;
      px[at] = line ? 0x78 : 0xe8; // B
      px[at + 1] = line ? 0x6e : 0xe4; // G
      px[at + 2] = line ? 0x64 : 0xde; // R
      px[at + 3] = 0xff; // A
    }
  }
  return nativeImage.createFromBitmap(px, { width: n, height: n });
}

ipcMain.on(CH.tabDrag, (e: IpcMainEvent, ask: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:drag', e);
  if (typeof ask !== 'number' || !Number.isInteger(ask) || ask < 1) return drop('tab:drag', e);
  const file = draggable.get(comingKey(tab.id, ask));
  if (file === undefined) return drop('tab:drag', e); // not a file this tab brought over: there is nothing to drag
  void handOver(tab, ask, file);
});

// Several of them at once. The same rule as one: the view holds numbers, main holds the paths, and only a
// file this tab really brought over and that is really still there is handed to the system (plan B2.7).
ipcMain.on(CH.tabDragAll, (e: IpcMainEvent, asks: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:drag-all', e);
  if (!Array.isArray(asks) || asks.length < 2 || asks.length > MOST_AT_ONCE) return drop('tab:drag-all', e);
  // Each ask is carried with its own number, because a file that has gone is answered on its own line and
  // a line cannot be found again from a path alone.
  const want: { ask: number; file: string }[] = [];
  for (const ask of asks) {
    if (typeof ask !== 'number' || !Number.isInteger(ask) || ask < 1) return drop('tab:drag-all', e);
    const file = draggable.get(comingKey(tab.id, ask));
    if (file === undefined) return drop('tab:drag-all', e);
    if (!want.some((w) => w.file === file)) want.push({ ask, file });
  }
  void handOverAll(tab, want);
});

async function handOverAll(tab: Tab, want: { ask: number; file: string }[]): Promise<void> {
  const here: string[] = [];
  const gone: number[] = [];
  for (const { ask, file } of want) {
    try {
      const f = await stat(file);
      if (!f.isFile()) throw new Error('not a file');
      here.push(file);
    } catch {
      gone.push(ask);
    }
  }
  if (tabs.get(tab.id) !== tab) return;
  // A file that has gone since it landed is left out of the drag, and its own line is told so, exactly as a
  // single drag tells it: a drag that quietly hands over two of three is a drag he would believe was three
  // (NOTHING fails silently).
  for (const ask of gone) {
    draggable.delete(comingKey(tab.id, ask));
    sendTo(tab.view, CH.tabFilePage, { id: ask, dragGone: true });
  }
  if (here.length === 0) {
    says('None of those files is there', true);
    return tellShell();
  }
  if (gone.length > 0) {
    says(`Dragging ${here.length} of ${here.length + gone.length}: ${gone.length} gone`, true);
    tellShell();
  }
  dragsAsked++;
  // Before the lab branch, so the lab walks the same road the system does. It used to be made only on the
  // way to startDrag, so no probe ever saw what the hand would be holding and the 32-pixel stamp he
  // complained about could not have been measured here at all.
  const icon = await dragIconFor(here[0]!);
  if (labWatchesDrags) {
    // The lab stands where the system would, and it must answer as the system does: a drag it takes is a
    // drag that has ended, or the page would never be told and the probe below would be proving nothing.
    // Awaited, because startDrag holds until the hand lets go and a lab that let go at once could not
    // show what the pane does while a drag of its own is still in the air.
    // In a finally for the same reason the real one is: whatever happens while the hand is holding the
    // files, the page is told the drag is over, or it goes on offering itself as a place to drop them.
    try {
      await labWatchesDrags(here.join('\n'));
    } catch (e) {
      faultHappened('a drag could not be carried out', String(e));
    } finally {
      sendTo(tab.view, CH.tabFilePage, { id: want[0]?.ask ?? 0, dragDone: true });
    }
    return;
  }
  // Electron's own type wants one file as well as the list; the list is what the system is given, and the
  // first of them is named as that one so the two can never disagree.
  try {
    if (tabs.get(tab.id) === tab) tab.view.webContents.startDrag({ file: here[0]!, files: here, icon });
  } catch (e) {
    faultHappened('a drag of several files could not be started', String(e));
  } finally {
    if (tabs.get(tab.id) === tab) sendTo(tab.view, CH.tabFilePage, { id: want[0]?.ask ?? 0, dragDone: true });
  }
}

// What main knows about a file is what it knew when the file landed, and the download folder is his: a file
// can be moved, renamed or deleted between landing and the hand reaching for it. So it is looked for again
// before it is handed to the system, and if it has gone the window says so rather than handing over a path to
// nothing (NOTHING fails silently).
async function handOver(tab: Tab, ask: number, file: string): Promise<void> {
  try {
    const f = await stat(file);
    if (!f.isFile()) throw new Error('not a file');
  } catch {
    draggable.delete(comingKey(tab.id, ask));
    sendTo(tab.view, CH.tabFilePage, { id: ask, dragGone: true });
    return;
  }
  if (tabs.get(tab.id) !== tab) return;
  dragsAsked++;
  const icon = await dragIconFor(file);
  if (labWatchesDrags) {
    // The lab stands where the system would, and it must answer as the system does: a drag it takes is a
    // drag that has ended, or the page would never be told and the probe below would be proving nothing.
    try {
      await labWatchesDrags(file); // as above: the lab lets go when it chooses
    } catch (e) {
      faultHappened('a drag could not be carried out', String(e));
    } finally {
      sendTo(tab.view, CH.tabFilePage, { id: ask, dragDone: true });
    }
    return;
  }
  // The window hands the file to the system itself. An icon is asked for from the system rather than drawn by
  // us, so what is under the hand is the file's own kind.
  // The end of the drag is said whatever happens in it. startDrag can throw, and when it did, the line
  // telling the page the drag was over never ran: the pane went on offering itself as a place to drop
  // something, ringed in the box's colour, for the rest of the session with no drag anywhere (his,
  // 2026-11-23: "the outline border orange STILL here"). A page left believing a drag is still in the air
  // is the same fault as a failure that says nothing.
  try {
    if (tabs.get(tab.id) === tab) tab.view.webContents.startDrag({ file, icon });
  } catch (e) {
    faultHappened('a drag could not be started', String(e));
  } finally {
    if (tabs.get(tab.id) === tab) sendTo(tab.view, CH.tabFilePage, { id: ask, dragDone: true }); // as above
  }
}
// How many drags main has acted on, for the lab.
let dragsAsked = 0;

// How much room the disk has left for one more file. The file being replaced, if there is one, is still there
// while the new one is written, so what must fit is the whole of the new file beside everything already on the
// disk, and not the difference between them.
async function roomFor(into: string, bytes: number): Promise<boolean> {
  try {
    const d = await statfs(into);
    return Number(d.bsize) * Number(d.bavail) >= bytes + spareOnDisk;
  } catch {
    return true; // a disk that will not say is not a reason to refuse: the write itself will say
  }
}

// Select to copy. A tab may leave plain text on the clipboard only while it is the tab in front of the window
// that is in use: a tab nobody is looking at cannot change what the next paste holds (plan B2.7).
// A new session, asked for by the tab (the picture's Reconnect, Now and Cancel; R while a bar is showing).
// A tab's box asked to be told where a paste begins and ends (or stopped asking): its own view says so.
ipcMain.on(CH.tabLink, (e, url: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof url !== 'string' || url === '') return drop('tab:link', e);
  linkAsked(tab, url);
});

ipcMain.on(CH.tabFolder, (e, path: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:folder', e);
  if (typeof path !== 'string' || path === '' || path.length > 4096 || /[\u0000-\u001f]/.test(path)) return drop('tab:folder', e);
  folderOf.set(tab.id, path);
  // Every tab on a box adds to that box's one list of folders, newest first, and every tab on it is told.
  if (tab.box) {
    const was = beenOn.get(tab.box.id) ?? [];
    if (was[0] !== path) {
      beenOn.set(tab.box.id, [path, ...was.filter((p) => p !== path)].slice(0, BEEN_KEPT));
      for (const t of tabs.values()) if (t.box?.id === tab.box.id && t.id !== tab.id) sendTo(t.view, CH.tabState, info(t));
    }
  }
  rememberTabs();
});
// The folders the tabs on each box have been in, newest first, for this run of the app. Kept in main
// because a tab's own trail goes with the tab, and the caret is asked where can I go on this box.
const beenOn = new Map<string, string[]>();
const BEEN_KEPT = 40;

// What one tab looks like, made into what every tab opens as. He asked for it by pointing at a window
// (2026-11-23), which is a better way to choose a default than three numbers in a dialog. Every value is
// judged here and never taken as sent: a view is the process most exposed to a hostile box (plan B2.7).
ipcMain.on(CH.tabLayout, (e, raw: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:layout', e);
  const said = raw as { paneSize?: unknown; termZoom?: unknown; filesShare?: unknown } | null;
  const num = (v: unknown, low: number, high: number): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high ? v : null;
  const paneSize = num(said?.paneSize, 0.5, 3);
  const termZoom = num(said?.termZoom, 50, 300);
  const filesShare = num(said?.filesShare, FILES_LEAST, FILES_MOST);
  if (paneSize === null || termZoom === null || filesShare === null) return drop('tab:layout', e);
  void (async () => {
    const saved = await boxes?.setSettings({ paneSize, termZoom, filesShare });
    if (saved?.ok === false) {
      says(`Not saved: ${saved.error}`, true);
      return tellShell();
    }
    // The tabs already open move to it as well. A default that only reaches the next tab he opens looks
    // from where he is sitting exactly like nothing happening.
    for (const t of tabs.values()) {
      paneSizeOf.set(t.id, paneSize);
      sendTo(t.view, CH.tabSettings, { paneSize, columns: boxes?.settings.columns ?? {}, columnsOff: boxes?.settings.columnsOff ?? [], rules: colourRules, folder: folderOf.get(t.id) ?? '', termZoom, filesShare });
    }
    rememberTabs();
    says('Layout set for every tab');
    tellShell();
  })();
});

ipcMain.on(CH.tabPaneSize, (e, size: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin)) return drop('tab:pane-size', e);
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0.5 || size > 3) return drop('tab:pane-size', e);
  paneSizeOf.set(tab.id, size);
  rememberTabs();
});

ipcMain.on(CH.tabPasteMode, (e, on: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof on !== 'boolean') return drop('tab:paste-mode', e);
  protectedPaste.set(tab.id, on);
});

ipcMain.on(CH.tabReopen, (e, now: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof now !== 'boolean' || !tab.box) return drop('tab:reopen', e);
  if (now) tab.reopen(true);
  else tab.stopReopen(true);
});

// What a right press landed on. It is only ever an answer to a press main itself saw, within the moment main
// gave it: an answer to nothing is counted and dropped, so a view cannot open a menu or lose a paste of its
// own accord.
ipcMain.on(CH.tabRightClickWas, (e, what: unknown, selection: unknown, held: unknown, block: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || (what !== 'menu' && what !== 'paste' && what !== 'none') || typeof selection !== 'boolean' || typeof held !== 'boolean' || typeof block !== 'boolean') return drop('tab:right-click-was', e);
  const asked = rightClicks.get(tab.id);
  if (!asked || asked.answered || Date.now() - asked.at > RIGHT_CLICK_WAIT_MS) return void rightClicksRefused++;
  asked.answered = true;
  // Nothing was under it that a right press means anything on: no menu, and above all no paste. It is still
  // answered rather than left to run out, so the moment's wait does not end in a paste either.
  lastRightClick = what;
  if (what === 'none') return;
  if (what === 'paste') return void pasteInto(tab, 'a right-click');
  openTermMenu(tab, asked, selection, held, block);
});

ipcMain.on(CH.tabCopy, (e, text: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof text !== 'string' || text.length > COPY_MAX) return drop('tab:copy', e);
  // Nothing to copy, said by the view because main cannot know: the selection held only blank grid, so no
  // copy was attempted and the clipboard still holds what it held. This was the last place a copy could
  // fail with nobody saying anything, which is how he was able to report it ten times.
  if (text.length === 0) {
    if (tab.id !== active) return;
    says('Nothing to copy', true, true);
    return tellShell();
  }
  // A new selection ends the last copy's claim, whatever happens to this one.
  //
  // The status row holds what it was last told until it is told something else, and a copy that is refused
  // used to tell it nothing. So a "Copied 12 lines" from some earlier selection sat there over a clipboard
  // that this selection never reached, and the row looked like it was answering the selection he had just
  // made: he read it as a copy, pressed Ctrl+V, and got whatever was on the clipboard before (his,
  // 2026-11-22: "the footer stil says copied X BUT on paste it doesnt paste the selected shit"). The claim
  // goes the moment a new selection arrives, and only a write that has been read back puts one there again.
  if (doneText.startsWith('Copied ')) {
    says('');
    tellShell();
  }
  // A refused copy says so. It used to be counted and dropped in silence, so a selection that never
  // reached the clipboard looked exactly like one that did: he pressed Ctrl+V and got whatever was there
  // before, and reported it ten times (his, 2026-11-23: "the copy select lines is STILL not working, if i
  // had copied something recently it doesnt overwrite it"). Which of the three stopped it is named,
  // because "it did not copy" sends nobody anywhere.
  if (tab.id !== active || raised() || !inUse()) {
    copiesRefused++;
    says(
      // Four words at most. He read these as stories and said so twice in one message (2026-11-26: "why
      // its telling sentences, its simple, nothing was copied or copied"). The cause still has to be in
      // there, because "it did not copy" sends nobody anywhere, so it is the verdict and then the cause in
      // two words, not a sentence explaining itself.
      tab.id !== active
        ? 'Not copied: another tab'
        : raised()
          ? 'Not copied: a question is open'
          : 'Not copied: Berth lost the keyboard',
      true,
      true,
    );
    return tellShell();
  }
  void copyOut(text);
});

// How many times a write to the clipboard did not take, and how many of those a second try saved.
let clipboardMissed = 0;
let clipboardSaved = 0;
// How many of the next writes the lab makes do nothing, standing for a Windows clipboard another program is
// holding. There is no way to hold the clipboard open from inside this lab, and the thing worth proving is
// not Windows' locking but what Berth does when a write does not take.
let labEatsWrites = 0;

// Put text on the clipboard, and do not say it is there until it is.
//
// Windows lets one program hold the clipboard open at a time, and a write made while something else holds
// it does nothing at all. Electron's writeText has no answer to give back, so this used to say "Copied 12
// lines" on the status row in the same breath as a write that had not happened, and the next Ctrl+V gave
// him whatever was on the clipboard before (his, 2026-11-22: "the footer says copiedd X lines i do ctrl V
// and nothign was copied it happens sometimes sometiems not"). So the write is read back, tried once more
// if it did not take, and what the status row says is what is true of the clipboard afterwards.
async function copyOut(text: string): Promise<void> {
  const took = async (): Promise<boolean> => {
    try {
      return (await clipboard.readText()) === text;
    } catch {
      return false;
    }
  };
  const write = (): void => {
    if (labEatsWrites > 0) {
      labEatsWrites--;
      return; // a write that does nothing, which is exactly what Windows does under a lock
    }
    try {
      clipboard.writeText(text);
    } catch {
      // the read-back below is what decides, not the throw
    }
  };
  write();
  if (!(await took())) {
    clipboardMissed++;
    // Whoever is holding it holds it for a moment. One try after a breath was too thin: a program that
    // watches the clipboard, which is what a clipboard history is, can hold it across several of these.
    // Five tries over about half a second, growing apart, and only then is he told it did not happen.
    let saved = false;
    for (const wait of [40, 80, 120, 200]) {
      await new Promise((go) => setTimeout(go, wait));
      write();
      if (await took()) {
        saved = true;
        break;
      }
    }
    if (!saved) {
      says('Not copied: the clipboard is held', true, true);
      return tellShell();
    }
    clipboardSaved++;
  }
  const lines = text.split('\n').length;
  says(`Copied ${lines} ${lines === 1 ? 'line' : 'lines'}`, false, true);
  tellShell();
}

// Text from a tab into a file. The view hands over what to write and what it is in words; main asks him
// where it goes and writes it. The same guards as the clipboard: the tab in front, in a window being typed
// into, with nothing of the shell's over it, because a file written by a box's output while he is looking
// at something else is a file he did not ask for.
let savingToFile = false;
ipcMain.on(CH.tabSave, (e, text: unknown, what: unknown) => {
  const tab = tabByContents.get(e.sender.id);
  if (!tab || !fromMainFrameOf(e, tab.origin) || typeof text !== 'string' || typeof what !== 'string' || text.length === 0 || text.length > SAVE_MAX || what.length > 60) return drop('tab:save', e);
  if (tab.id !== active || raised() || !inUse() || savingToFile) return void savesRefused++;
  void saveToFile(tab, text, what);
});

async function saveToFile(tab: Tab, text: string, what: string): Promise<void> {
  if (!win || savingToFile) return;
  savingToFile = true;
  const when = new Date();
  const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')} ${String(when.getHours()).padStart(2, '0')}${String(when.getMinutes()).padStart(2, '0')}`;
  const called = safeName(`${tab.box?.name ?? `tab ${tab.id}`}${tab.place === '' ? '' : ` ${tab.place}`} ${stamp}.txt`).name;
  let picked: string | undefined;
  try {
    if (labSavesToFile) picked = labSavesToFile();
    else {
      const answer = await dialog.showSaveDialog(win, { title: `Save ${what}`, defaultPath: path.join(downloadsInto(), called), buttonLabel: 'Save', filters: [{ name: 'Text', extensions: ['txt'] }], properties: ['createDirectory', 'showOverwriteConfirmation', 'dontAddToRecent'] });
      picked = answer.canceled ? undefined : answer.filePath;
    }
  } catch (err) {
    savingToFile = false;
    says(`Not saved: ${err instanceof Error ? err.message : String(err)}`, true);
    return tellShell();
  }
  savingToFile = false;
  if (picked === undefined || picked === '') {
    says('Nothing was saved', true);
    return tellShell();
  }
  // Still the tab in front of a window in use: the chooser was open for as long as he took over it, and what
  // was true when he pressed the key is asked again before anything is written.
  if (tabs.get(tab.id) !== tab || tab.id !== active || !inUse()) {
    savesRefused++;
    says('Not saved: the window moved on', true);
    return tellShell();
  }
  try {
    await writeFile(picked, text, 'utf8');
  } catch (err) {
    const id = faultLog().say({ what: 'save', detail: `a file a tab asked to save could not be written`, tab: tab.id });
    says(`Not saved: ${err instanceof Error ? err.message : String(err)}${id ? ` (fault ${id})` : ''}`, true);
    return tellShell();
  }
  const lines = text.split('\n').length;
  savedTo = picked;
  says(`Saved ${lines} ${lines === 1 ? 'line' : 'lines'} to ${path.basename(picked)}`);
  tellShell();
}
// The lab cannot press a button in the system's own chooser, so the self-test answers it here instead.
let labSavesToFile: (() => string | undefined) | null = null;
let savesRefused = 0;
let savedTo = '';

ipcMain.on(CH.shellCmd, (e, cmd: unknown) => {
  if (!shell || e.sender.id !== shell.webContents.id || !fromMainFrameOf(e, 'app://shell')) {
    drop('shell:cmd');
    return;
  }
  const c = cmd as Partial<ShellCmd> | null;
  // Without the password nothing opens: before unlock the shell's only messages are the gate's, and the one
  // thing beside them it may still ask for is the window itself. Berth draws no title bar of its own, so
  // those three buttons are the only way to move this screen, put it out of the way or close it, and until
  // now every one of them was dropped here: a window that cannot be minimized or closed until a password is
  // typed has taken the machine hostage, and the one he noticed was maximize not working (2026-11-18).
  // Nothing else is let through, and `window` reaches no box, no key and no file.
  if (!gate?.unlocked && c?.op !== 'window') {
    drop('shell:cmd');
    return;
  }
  const isBox = (v: unknown): v is string => typeof v === 'string' && !!boxes?.get(v);
  if (c?.op === 'new') openTab();
  else if (c?.op === 'open' && isBox(c.box) && typeof c.place === 'string') {
    const box = boxes!.get(c.box)!;
    const t = openTab(c.box, c.place);
    says(t ? '' : box.pin === '' ? `${box.name} not checked yet` : `No more tabs: ${TABS_MAX} at most`, !t);
    tellShell();
  } else if (c?.op === 'overlay' && typeof c.on === 'boolean') {
    shellBusy = c.on;
    stack();
  } else if (c?.op === 'addBox' && typeof c.req === 'number' && boxes) {
    const b = boxes;
    // A key file chosen for this box is used in place of a key made here. It must have opened first: adding
    // with a file that has not opened would be adding with no key at all.
    const chosen = keyFile;
    const withKey = chosen && chosen.shown.publicKey !== '' ? { file: chosen.bytes, passphrase: chosen.passphrase } : undefined;
    if (chosen && !withKey) {
      added = { req: c.req, ok: false, id: '', error: chosen.shown.fault || 'that key file has not opened yet', fields: {} };
      tellShell();
      return;
    }
    void b.add(c.draft as BoxDraft, withKey).then((r) => {
      added = { req: c.req!, ok: r.ok, id: r.ok ? r.id : '', error: r.ok ? '' : r.error, fields: r.ok ? {} : (r.fields ?? {}) };
      if (r.ok) {
        const brought = withKey !== undefined;
        dropKeyFile();
        // A box whose key came from a file is still checked before it opens: the check is about who the box
        // is, not about how Berth got its key. What it does not need is the block run on the box, because the
        // box already holds this key: that is the whole point of bringing one in (plan O1).
        openCheck = r.id;
        askedAt.set(r.id, [new Date().toISOString()]);
        b.reach(r.id);
        // The box's check opens at once, which says it was added.
        says('');
      }
      tellShell();
    });
  } else if (c?.op === 'editBox' && typeof c.req === 'number' && isBox(c.box) && boxes) {
    const b = boxes;
    const id = c.box;
    const was = b.get(id)!.name;
    void b.edit(id, c.draft as BoxDraft).then((r) => {
      added = { req: c.req!, ok: r.ok, id: r.ok ? r.id : '', error: r.ok ? '' : r.error, fields: r.ok ? {} : (r.fields ?? {}) };
      if (r.ok) {
        const now = b.get(id)!;
        says(now.pin === '' ? `${now.name}: address changed, check again` : '');
      }
      tellShell();
    });
  } else if (c?.op === 'forgetIdentity' && isBox(c.box) && boxes) {
    const b = boxes;
    const id = c.box;
    void b.forget(id).then((r) => {
      says(r.ok ? '' : `Not forgotten: ${r.error}`, !r.ok);
      tellShell();
    });
  } else if (c?.op === 'removeBox' && isBox(c.box) && boxes) {
    const b = boxes;
    const id = c.box;
    const name = b.get(id)!.name;
    // Every tab on that box goes with it: there is nothing left for them to be on.
    for (const t of [...tabs.values()]) if (t.box?.id === id) closeTab(t.id);
    void b.remove(id).then((r) => {
      says(r.ok ? '' : `Not deleted: ${r.error}`, !r.ok);
      tellShell();
    });
  } else if (c?.op === 'check' && isBox(c.box)) {
    openCheck = c.box;
    askedAt.set(c.box, [...(askedAt.get(c.box) ?? []).slice(-3), new Date().toISOString()]);
    boxes!.reach(c.box);
  } else if (c?.op === 'paste' && isBox(c.box) && c.box === openCheck && typeof c.text === 'string' && c.text.length <= 64 * 1024) {
    boxes!.paste(c.box, c.text);
  } else if ((c?.op === 'trust' || c?.op === 'trustThenVisit') && isBox(c.box) && c.box === openCheck) {
    const b = boxes!;
    const id = c.box;
    const thenVisit = c.op === 'trustThenVisit';
    void b.trust(id).then((r) => {
      if (r.ok) {
        openCheck = '';
        const box = b.get(id)!;
        says('');
        // Pinned first, always. Only now, with the box's identity settled, may the one screen that asks for a
        // password open (decision O2, point 1). The other way round, this would be a way to hand a password to
        // a machine pretending to be his.
        // A box whose key is not on it yet is signed in to with its password, as MobaXterm does (G1).
        // A box whose key is not on it opens its sign-in from here: openTab asks for the password itself.
        if (thenVisit) openFirstVisit(id);
        else openTab(id, '');
        stack();
      } else says(`Not trusted: ${r.error}`, true);
      tellShell();
    });
  } else if (c?.op === 'closeCheck' && isBox(c.box)) {
    boxes!.cancelCheck(c.box);
    if (openCheck === c.box) openCheck = '';
    tellShell();
  } else if (c?.op === 'termMenu') {
    // The press was on the window's own surface, so main saw it. The menu is taken down first, because the
    // line that pastes is refused while anything of the shell's is over the tabs, and that is the same guard
    // that makes a paste his own doing rather than a page's.
    const tab = closeTermMenu('a line of it was pressed');
    if (!tab) {
      tellShell();
      return;
    }
    if (c.line === 'paste') void pasteInto(tab, 'the terminal menu');
    else if (c.line === 'copy') sendTo(tab.view, CH.tabCopyAsk, true);
    else if (c.line === 'all') sendTo(tab.view, CH.tabWhole, true);
    else if (c.line === 'save') sendTo(tab.view, CH.tabSaveAsk, true);
    else if (c.line === 'clear') sendTo(tab.view, CH.tabClear, true);
    else if (c.line === 'blockCommand') sendTo(tab.view, CH.tabBlockAsk, 'command');
    else if (c.line === 'blockBoth') sendTo(tab.view, CH.tabBlockAsk, 'command-and-output');
    else if (c.line === 'blockSave') sendTo(tab.view, CH.tabBlockAsk, 'output-to-file');
    tellShell();
  } else if (c?.op === 'shutTermMenu') {
    closeTermMenu('the window said it went');
    tellShell();
  } else if (c?.op === 'copyIdentity' && isBox(c.box) && (c.which === 'linux' || c.which === 'windows')) {
    // Main writes only text it holds itself: one of the two commands that print a box's identity.
    void clipboard.writeText(c.which === 'linux' ? IDENTITY_LINUX : IDENTITY_WINDOWS);
    says('Copied', false, true);
    tellShell();
  } else if (c?.op === 'select' && typeof c.id === 'number' && tabs.has(c.id)) {
    // A press on a tab (H1): its own question in front if it has one, any other question put away.
    askTo(askNow()?.tab === c.id);
    goToTab(c.id);
  } else if (c?.op === 'askFront') {
    askTo(true);
    tellShell();
  } else if (c?.op === 'openLink' && waitingLink) closeLink(true);
  else if (c?.op === 'dropLink' && waitingLink) closeLink(false);
  else if (c?.op === 'sendPaste' && waitingPaste) closePaste(true);
  else if (c?.op === 'dropPaste' && waitingPaste) closePaste(false);
  // A tab dragged to another place in the strip. Main owns the order the tabs are in, so the view says
  // which tab moved and which one it is now in front of, and main rebuilds its own order from that: a view
  // that could hand over an order would be a view that decides what the window holds. A tab that is not
  // there, or a tab dropped on itself, changes nothing.
  else if (c?.op === 'moveTab' && typeof c.id === 'number' && typeof c.before === 'number') {
    const moving = tabs.get(c.id);
    if (!moving || c.id === c.before) return;
    const order = [...tabs.values()].filter((t) => t.id !== c.id);
    const at = c.before === 0 ? order.length : order.findIndex((t) => t.id === c.before);
    if (c.before !== 0 && at < 0) return;
    order.splice(at, 0, moving);
    tabs.clear();
    for (const t of order) tabs.set(t.id, t);
    keepBoxesTogether();
    tellShell();
    // What is open is written down in the order it is in, so the order he put them in is the order they
    // come back in tomorrow.
    rememberTabs();
  }
  else if (c?.op === 'window' && (c.do === 'minimize' || c.do === 'maximize' || c.do === 'close')) {
    // The window's own three buttons. Berth draws them, so it must do what they say; `close` goes the same way
    // as the window's own close, and not straight to an exit, so whatever stands in the way of closing stands
    // in the way of this button too.
    if (!win) return;
    windowAsked.push(c.do); // for the lab: a window manager decides what happens, but the asking is Berth's
    if (c.do === 'minimize') win.minimize();
    else if (c.do === 'close') fadeOutAndClose();
    else if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  } else if (c?.op === 'replaceMany' && replaceManyAsked) {
    answerReplaceMany?.(true);
  } else if (c?.op === 'keepMany' && replaceManyAsked) {
    answerReplaceMany?.(false);
  } else if (c?.op === 'cancelMany' && replaceManyAsked) {
    answerReplaceMany?.(null);
  } else if (c?.op === 'replaceFile' && replaceAsked) {
    answerReplacing(true);
  } else if (c?.op === 'keepFile' && replaceAsked) {
    answerReplacing(false);
  } else if (c?.op === 'closeApp') {
    // Asked and answered: close for real. The question is dropped first, so a second close is a plain close.
    closingAsked = null;
    closingForReal = true;
    fadeOutAndClose();
  } else if (c?.op === 'firstVisit') {
    openFirstVisit(String(c.box));
  } else if (c?.op === 'firstVisitGo') {
    // The password arrives here and goes no further than one short-lived process. It is not written to the
    // list, not to the log, not to the window's state, and not to this variable for longer than this call.
    runFirstVisit(String(c.box), typeof c.password === 'string' ? c.password : '', c.useKey !== false);
  } else if (c?.op === 'firstVisitAnswers') {
    // Answers to a box's own questions, on their way to the one sign-in that asked. They are taken only
    // while that sign-in is waiting for them and only for the box whose screen is open, and they are held
    // no longer than the call: not in the list, not in the log, not in the window's state.
    const give = answerFirstVisit;
    const asked = firstVisitShown;
    if (!give || !asked || asked.box !== String(c.box) || asked.phase !== 'answering') return void drop('shell:cmd');
    const answers = Array.isArray(c.answers) ? c.answers : [];
    if (answers.length !== asked.asked.length || answers.some((a) => typeof a !== 'string' || a.length > INPUT_MAX)) return void drop('shell:cmd');
    give(answers.map((a) => String(a)));
  } else if (c?.op === 'firstVisitClose') {
    // A screen closed while a box is waiting for an answer is an answer of its own: nobody is answering.
    answerFirstVisit?.(null);
    closeFirstVisit();
  } else if (c?.op === 'settings') {
    // A screen, not an action: opening it changes nothing and closing it changes nothing back.
    settingsOpen = c.show === true;
    stack();
    tellShell();
  } else if (c?.op === 'pickDownloads') {
    void pickDownloads();
  } else if (c?.op === 'askDownloads') {
    void (async () => {
      const saved = await boxes?.setSettings({ downloadsAlways: false });
      says(saved?.ok === false ? `Not saved: ${saved.error}` : '', saved?.ok === false);
      tellShell();
    })();
  } else if (c?.op === 'land') {
    // Every field read and bounded here: a message that is not one of the chooser's is dropped and counted.
    const one = landCmdOf(c);
    if (one && landAsk) landAsk.take(one);
    else droppedMessages++;
  } else if (c?.op === 'defaultDownloads') {
    void (async () => {
      const saved = await boxes?.setSettings({ downloads: '', downloadsAlways: false });
      says(saved?.ok === false ? `Not saved: ${saved.error}` : '', saved?.ok === false);
      tellShell();
    })();
  } else if (c?.op === 'paneSize') {
    const size = typeof c.size === 'number' && c.size >= 0.5 && c.size <= 3 ? c.size : 1;
    void (async () => {
      const saved = await boxes?.setSettings({ paneSize: size });
      says(saved?.ok === false ? `Not saved: ${saved.error}` : '', saved?.ok === false);
      tellShell();
    })();
  } else if (c?.op === 'pickKeyFile') {
    // Which file it is stays main's own, from the system's chooser: a view may type a passphrase, never name a
    // file (the same rule the way back from a damaged list follows).
    if (!win || !gate?.unlocked) return;
    const w = win;
    void dialog
      .showOpenDialog(w, { title: 'A key file you already have', properties: ['openFile', 'dontAddToRecent'] })
      .then((picked) => {
        const file = picked.filePaths[0];
        if (!picked.canceled && file) void chooseKeyFile(file);
      });
  } else if (c?.op === 'pickMobaFile') {
    // Which file it is stays main's own, from the system's chooser: the window asks for the chooser and is
    // told what was found, never where it was found (the same rule the key chooser follows).
    if (!win || !gate?.unlocked || !boxes?.loaded) return;
    const w = win;
    // Asked for from the settings: they close, because the list that comes back is a question of its own and
    // two questions on one screen is the fault he met this morning.
    settingsOpen = false;
    tellShell();
    void dialog
      .showOpenDialog(w, {
        title: 'Your MobaXterm sessions',
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: 'MobaXterm sessions', extensions: ['ini', 'mxtsessions'] }, { name: 'Every file', extensions: ['*'] }],
      })
      .then((picked) => {
        const file = picked.filePaths[0];
        if (!picked.canceled && file) void chooseMobaFile(file);
      });
  } else if (c?.op === 'dropMobaImport') {
    dropMoba();
    tellShell();
  } else if (c?.op === 'mobaPassphrase' && typeof c.text === 'string') {
    if (!moba || mobaAdding) return;
    mobaPassphrase.fill(0);
    mobaPassphrase = Buffer.from(c.text.slice(0, 1024), 'utf8');
    void openMobaKeys();
  } else if (c?.op === 'importBoxes' && Array.isArray(c.pick)) {
    const pick = c.pick.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < (moba?.rows.length ?? 0));
    if (pick.length === 0) return;
    void addMobaRows([...new Set(pick)]);
  } else if (c?.op === 'dropKeyFile') {
    dropKeyFile();
    tellShell();
  } else if (c?.op === 'keepApp') {
    closingAsked = null;
    says('');
    tellShell();
  } else if (c?.op === 'nameTab' && typeof c.id === 'number') {
    // What he calls one tab. The name is his own words, so it is held to a length and to characters that are
    // not control codes, and nothing of it is ever run anywhere: it is drawn on a tab and written in his own
    // locked list, and that is all it is for.
    const t = tabs.get(c.id);
    if (!t) return;
    const want = typeof c.name === 'string' ? c.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
    const hue = typeof c.colour === 'number' && Number.isInteger(c.colour) && c.colour >= 0 && c.colour <= BOX_COLOURS ? c.colour : 0;
    t.own = want;
    t.ownColour = hue;
    rememberTabs();
    tellShell();
  } else if (c?.op === 'close' && typeof c.id === 'number') closeTab(c.id);
  else drop('shell:cmd');
});

// The gate's three messages: from the shell view's own main frame only.
const fromShell = (e: IpcMainEvent): boolean => !!shell && e.sender.id === shell.webContents.id && fromMainFrameOf(e, 'app://shell');

ipcMain.on(CH.gateCreate, (e, password: unknown) => {
  if (!fromShell(e) || !gate || !(password instanceof Uint8Array)) return void drop('gate');
  void gate.create(password);
});

ipcMain.on(CH.gateUnlock, (e, password: unknown) => {
  if (!fromShell(e) || !gate || !(password instanceof Uint8Array)) return void drop('gate');
  void gate.unlock(password);
});

// A new password for the list he is already in (plan D1). The outcome is said on the status line, where every
// other outcome in this app is said, rather than on the gate's own screens: those are for a window that is
// locked, and this happens in a window that is not.
ipcMain.on(CH.gateChangePassword, (e, password: unknown) => {
  if (!fromShell(e) || !gate || !(password instanceof Uint8Array)) return void drop('gate');
  void gate.changePassword(password).then((how) => {
    says(how.said, !how.ok, true);
    tellShell();
  });
});

// The passphrase of a chosen key file. Raw bytes on their own channel, as every password is; used at once to
// open the file again and kept only while that file is chosen, so that adding the box can use it.
ipcMain.on(CH.keyPassphrase, (e, bytes: unknown) => {
  if (!fromShell(e) || !gate?.unlocked || !keyFile) return void drop('key');
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 1024) return void drop('key');
  keyFile.passphrase.fill(0);
  keyFile.passphrase = Buffer.from(bytes);
  bytes.fill(0);
  void tryKeyFile();
});

// A list that cannot be read: the ways back. The file is always main's own, never named by a view.
ipcMain.on(CH.gatePickRestore, (e) => {
  if (!fromShell(e) || !gate || !win || gate.state.phase !== 'damaged') return void drop('gate');
  const g = gate;
  void dialog
    .showOpenDialog(win, {
      title: 'A backup of the list',
      defaultPath: g.state.backupDir || path.dirname(listOnDisk),
      filters: [{ name: 'Berth list', extensions: ['berth'] }],
      properties: ['openFile'],
    })
    .then((picked) => {
      const file = picked.filePaths[0];
      if (!picked.canceled && file) g.chooseRestore(file);
    });
});

ipcMain.on(CH.gateUsePrevious, (e) => {
  if (!fromShell(e) || !gate || gate.state.phase !== 'damaged' || !gate.state.hasPrevious || listOnDisk === '') return void drop('gate');
  gate.chooseRestore(`${listOnDisk}.previous`);
});

ipcMain.on(CH.gateForgetRestore, (e) => {
  if (!fromShell(e) || !gate || gate.state.phase !== 'damaged') return void drop('gate');
  gate.forgetRestore();
});

ipcMain.on(CH.gateRestore, (e, password: unknown) => {
  // A password may be typed by the view; which file it opens is main's own and must already be chosen. A
  // message that arrives without one is a message the view may not send: it is dropped and counted, not
  // turned into something the person is told (plan B2.7).
  if (!fromShell(e) || !gate || !(password instanceof Uint8Array) || gate.state.phase !== 'damaged' || gate.state.restoreFrom === '') return void drop('gate');
  void gate.restore(password);
});

ipcMain.on(CH.gatePickBackup, (e) => {
  if (!fromShell(e) || !gate || !win || gate.state.phase !== 'create') return void drop('gate');
  const g = gate;
  void dialog.showOpenDialog(win, { title: 'Backup folder', defaultPath: g.state.backupDir, properties: ['openDirectory', 'createDirectory'] }).then((picked) => {
    const dir = picked.filePaths[0];
    if (!picked.canceled && dir) void g.setBackupDir(dir);
  });
});

// The meter's two messages. They carry numbers only, and only from a known view's own main frame.
function knownView(e: IpcMainEvent): { tab: Tab | null } | null {
  const tab = tabByContents.get(e.sender.id);
  if (tab) return fromMainFrameOf(e, tab.origin) ? { tab } : null;
  if (shell && e.sender.id === shell.webContents.id && fromMainFrameOf(e, 'app://shell')) return { tab: null };
  return null;
}

ipcMain.on(CH.meterReport, (e, numbers: unknown) => {
  const from = knownView(e);
  if (!from || !meter.fromView(numbers, from.tab ? from.tab.id : 0)) drop('meter:report', e);
});

ipcMain.on(CH.meterFrame, (e) => {
  const from = knownView(e);
  if (!from) {
    drop('meter:frame', e);
    return;
  }
  if (from.tab) meter.tabPainted(from.tab.id);
  else meter.firstFrame();
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-redirect', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

app.on('window-all-closed', () => app.quit());

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  // A second launch changes nothing here, and its arguments are never read.
  app.on('second-instance', () => {
    if (win) win.focus();
  });

  void app.whenReady().then(async () => {
    const kind = !app.isPackaged ? 'dev' : LAB ? 'lab' : 'release';
    const asked = process.env['SSHAPP_SELFTEST'] ?? '';
    SELFTEST = kind !== 'release' && ['all', 'engine-must-be-refused', 'hold', 'seven', 'picture', 'direction', 'gate-unlock', 'gate-restore', 'gate-shot', 'boxes-ui'].includes(asked) ? asked : '';
    if (SELFTEST === 'direction') await listFiles('directions');
    await listFiles('shell');
    await listFiles('tab');
    await readRules();
    // A lab or development run may ask for a window size (for pictures). A release build never reads this.
    const asksSize = kind !== 'release' ? /^(\d{3,4})x(\d{3,4})$/.exec(process.env['SSHAPP_WINDOW'] ?? '') : null;
    meter.start();
    setInterval(lookPace, PACE_EVERY_MS).unref();
    harden(session.defaultSession);
    const shellSession = session.fromPartition('shell', { cache: false });
    harden(shellSession);

    // No frame of Windows' own: the bar at the top of the shell is Berth's title bar, with Berth's own mark,
    // name and three buttons. `titleBarStyle: 'hidden'` rather than `frame: false`, because it takes away the
    // title bar and leaves the window itself alone: the edges still resize, and Windows still snaps the window
    // to a side or a corner, which a frameless window has to imitate badly or go without.
    // Where it was last time, if that is still a place on this machine's screens. A window remembered on a
    // screen that is no longer there would open off the edge, so the place is taken only when it overlaps a
    // display, while the size is taken either way.
    shapeFile = path.join(app.getPath('userData'), 'window.json');
    const was = kind === 'release' || !asksSize ? await readShape() : null;
    const onScreen = was ? screen.getAllDisplays().some((d) => was.x + was.w > d.workArea.x && was.x < d.workArea.x + d.workArea.width && was.y + was.h > d.workArea.y && was.y < d.workArea.y + d.workArea.height) : false;
    win = new BaseWindow({
      ...(was ? { width: was.w, height: was.h } : { width: 1280, height: 800 }),
      ...(was && onScreen ? { x: was.x, y: was.y } : {}),
      minWidth: 800,
      minHeight: 500,
      backgroundColor: '#161e25',
      title: 'Berth',
      useContentSize: !was,
      titleBarStyle: 'hidden',
      // Nothing is shown until there is something drawn in it. The window used to appear as an empty frame
      // and fill in afterwards, which is what a start looks like when it has no weight at all (his,
      // 2026-11-21). Nothing is delayed to make it feel otherwise: it is shown the moment its first screen
      // has painted, which on his machine is immediately.
      show: false,
    });
    const readShapeMax = was?.max === true;
    if (asksSize) win.setContentSize(Number(asksSize[1]), Number(asksSize[2]));
    win.setMenu(null);
    shell = new WebContentsView({ webPreferences: viewPrefs(shellSession, 'preload-shell.js', true) });
    warmDrives(); // the drive labels, asked of Windows once, so the first folder chooser does not wait
    // The machine going to sleep stops main as surely as any work does: noted, so a long wait across a sleep is
    // named as that and not mistaken for Berth (busy.ts).
    {
      let sleptAt = -1;
      powerMonitor.on('suspend', () => void (sleptAt = performance.now()));
      powerMonitor.on('resume', () => {
        if (sleptAt >= 0) busy.note({ what: 'machine asleep', at: sleptAt, ms: performance.now() - sleptAt });
        sleptAt = -1;
      });
    }
    // The shell's middle is clear: when it is above the tabs (a menu or dialog open), the tab shows through it.
    shell.setBackgroundColor('#00000000');
    win.contentView.addChildView(shell);
    shell.webContents.once('did-finish-load', () => {
      tellShell();
      tellGate();
    });
    // The first real frame, not merely the page's load: a loaded page with nothing painted is the empty
    // frame again. A window that somehow never paints is shown anyway after a moment, because a window that
    // never appears is far worse than one that appears bare.
    const showWindow = (why: 'painted' | 'loaded' | 'late'): void => {
      if (!win || win.isDestroyed()) return;
      // Whichever of the three arrives first is the reason, whether or not the window still has to be
      // shown: a window that some run brings up by itself would otherwise leave this saying 'never', and a
      // probe reading 'never' could not tell a good start from a bare one.
      if (shownBecause === 'never') shownBecause = why;
      // The keyboard goes to the surface the moment there is one, whoever brought the window up. A window
      // takes the focus itself and leaves the surface inside it unfocused, so the first screen he meets at
      // every start, the password, had no cursor in it and nothing he typed went anywhere (his,
      // 2026-11-22: "the password field no longer has coursur text"). This sits above the line below
      // because a window that was already up returns there, and it is the first frame that matters here,
      // not who showed it.
      if (!handedKeyboardOnShow && shell && !shell.webContents.isDestroyed()) {
        shell.webContents.focus();
        handedKeyboardOnShow = true;
      }
      if (win.isVisible()) return;
      win.show();
      if (readShapeMax) win.maximize();
    };
    shell.webContents.once('paint', () => showWindow('painted'));
    shell.webContents.once('did-finish-load', () => setTimeout(() => showWindow('loaded'), 120).unref());
    setTimeout(() => showWindow('late'), 2500).unref();
    // The same keys when the focus is on the shell itself: the row of tabs, a menu, the status line.
    shell.webContents.on('before-input-event', (e, input) => {
      if (windowKey(input)) e.preventDefault();
    });
    // The key process, and the lock in front of everything else.
    const listFile = path.join(app.getPath('userData'), 'list.berth');
    listOnDisk = listFile;
    const backups = LAB_PROFILE ? path.join(LAB_PROFILE, 'backups') : path.join(app.getPath('documents'), 'Berth backups');
    let hardeningSaid = false;
    const k = new KeyProc(ENGINE_BIN, ENGINE_HASHES, listFile, () => {
      // Written once, the first time the key process is ready: what the system gave it about its own memory,
      // in the one place he already reads numbers from (plan B9, B10). A refusal is a line he can find.
      if (!hardeningSaid && k.state === 'ready') {
        hardeningSaid = true;
        faultLog().say({ what: 'measured', detail: `the key process asked the system about its own memory: ${k.hardened.length ? k.hardened.join('; ') : 'it said nothing'}` });
      }
      void g.keysChanged();
    });
    firstVisit = firstVisitWith(ENGINE_BIN, ENGINE_HASHES);
    const b = new Boxes(k, identifyWith(ENGINE_BIN, ENGINE_HASHES), firstConnection.block, tellShell, () => new Date(), (f) => faultLog().say(f));
    const g = new Gate(k, tellGate, backups, (publicPart, keyInfos) => {
      b.load(publicPart, keyInfos);
      // The boxes are known now, so the tabs of the last session can be opened. Anything earlier has no box
      // to open on.
      openWhatWasOpen();
    });
    keys = k;
    gate = g;
    boxes = b;
    void k.start();
    win.on('resize', () => {
      layout();
      rememberShape();
    });
    win.on('move', () => rememberShape());
    // F10: coming back to Berth from another window clears the terminal's selection in the tab in front. The
    // window's own focus, not a view's: moving between Berth's tabs and panes never blurs the window, so it
    // never clears anything. Only after the window really was left.
    win.on('blur', () => void (windowLeft = true));
    win.on('focus', () => {
      if (!windowLeft) return;
      windowLeft = false;
      const front = tabs.get(active);
      if (front && !front.view.webContents.isDestroyed()) sendTo(front.view, CH.tabUnselect, true);
    });
    // The window can be maximized and restored without either button being pressed: a double-click on the bar,
    // Windows' own snapping, the keyboard. The button must show where the window stands whatever moved it.
    win.on('maximize', () => {
      tellShell();
      rememberShape();
    });
    win.on('unmaximize', () => {
      tellShell();
      rememberShape();
    });
    // Closing the window ends every session in it, so it asks first and names what would go. Every way of
    // closing comes through here: Berth's own close button (which calls win.close()), Alt+F4, and the taskbar.
    win.on('close', (e: Electron.Event) => {
      if (closingForReal) {
        // On the way out, what was open is written down at once: there is no later, and the morning's offer
        // is the whole point of having written it. The window's own shape goes down with it.
        closingForGood = true;
        writeDownTheMeter();
        rememberShape(true);
        rememberTabs(true);
        return;
      }
      const would = whatWouldEnd();
      // Asked only where something is at stake. A window with seven tabs in it, all of them places that
      // keep running and nothing moving, closes without a word: there is nothing to lose and nothing to
      // ask about.
      if (would.live.length === 0 && would.moving.length === 0) {
        closingForGood = true;
        rememberShape(true);
        rememberTabs(true);
        return; // nothing to lose: it closes as it always did
      }
      e.preventDefault();
      // Whatever brought the close this far, the window he is being asked about must be on the screen to
      // be answered. Nothing below this line may leave it faded.
      undoFade();
      closingAsked = would;
      tellShell();
    });
    win.on('closed', () => {
      keys?.close();
      for (const t of tabs.values()) t.engine.close();
      win = null;
    });
    layout();
    const shellLoaded = shell.webContents.loadURL('app://shell/index.html');
    // One line for whoever started the app from a terminal or a test: it is up, and what kind of build it is.
    void shellLoaded.then(() => process.stderr.write(`READY kind=${kind} ms=${Math.round(process.uptime() * 1000)}\n`));
    // And one more once the lock knows where it stands: "create" on a first start, "locked" after that.
    const said = setInterval(() => {
      if (g.state.phase === 'starting') return;
      clearInterval(said);
      process.stderr.write(`GATE ${g.state.phase}\n`);
    }, 50);

    if (SELFTEST) {
      const { runSelfTest } = await import('./selftest');
      await runSelfTest({ gate: g, keys: k, boxes: b, signsRefused: () => signsRefused, signsPassedOn: () => signsPassedOn, signAs: (boxId: string, req: SignRequest) => {
        const box = b.get(boxId);
        return box ? signFor(box, req) : Promise.resolve({ error: 'no such box' });
      }, listFile, backups, shell, shellLoaded, openTab, closeTab, tabs, shellState, dropped: () => droppedMessages, droppedOn: () => Object.fromEntries(droppedOn), lateFromClosed: () => lateFromClosed, missing: () => Object.fromEntries(missing), opened: () => ({ url: lastOpened, asked: opensAsked, refused: linksRefused }), windowAsked: () => [...windowAsked], keysRefused: () => keysRefused, bellsHeard: () => bellsHeard, bellsQuieted: () => bellsQuieted, rightClicksRefused: () => rightClicksRefused, rightClicksSeen: () => rightClicksSeen, rightClicksUnpressed: () => rightClicksUnpressed, typedInto: (tab: number) => typedInto.get(tab) ?? 0, typedAtPrompt: (tab: number) => typedAtPrompt.get(tab) === true, pastesRefused: () => pastesRefused, clearTab: (id: number) => { const t = tabs.get(id); if (t) sendTo(t.view, CH.tabClear, true); }, overlayOn: () => raised(), windowInUse: () => inUse(), downloads: downloadsInto(), filesAsked: () => Object.fromEntries(filesAsked), filesAskedWhere: () => Object.fromEntries(filesAskedWhere), told: () => ({ decided: wouldTell, shown: notified }), faults: async () => { await faultLog().settled(); return { ...faultLog().counts, lately: faultLog().lately, file: faultLog().file }; }, chooseKeyFile, chooseMobaFile, mobaNow: () => mobaShown(), chooseToSend: (answer: (() => string | string[] | undefined) | null) => void (labChoosesAFile = answer), savesTo: (answer: (() => string | undefined) | null) => void (labSavesToFile = answer), saves: () => ({ refused: savesRefused, to: savedTo }), stillToSend: (tab: number) => queuedToSend.get(tab)?.paths.length ?? 0, mostSendingAtOnce: (reset?: boolean) => { const was = mostSendingAtOnce; if (reset === true) mostSendingAtOnce = 0; return was; }, watchDrags: (watch: ((file: string) => void | Promise<void>) | null) => void (labWatchesDrags = watch), chooseFolder: (answer: (() => string | undefined) | null) => void (labChoosesAFolder = answer), chooseDownloadFolder: (answer: (() => string | undefined) | null) => void (labChoosesDownloadFolder = answer), landWith: (io: LandIO | null) => void (labLand = io), askedWhereToLand: () => askedWhereToLand, settingsNow: () => boxes?.settings ?? { ...SETTINGS_DEFAULT }, lastTabsNow: () => boxes?.lastTabs ?? [], paneSizesNow: () => [...paneSizeOf.entries()], shapeNow: () => shapeNow, clipboard: () => ({ missed: clipboardMissed, saved: clipboardSaved }), copiesRefused: () => copiesRefused, eatWrites: (n: number) => void (labEatsWrites = n), holdRightClick: (ms: number) => void (labHoldsRightClick = ms), lastRightClick: () => lastRightClick, menuShutBy: () => menuShutBy, termMenuNow: () => (termMenu ? `${termMenu.tab}@${termMenu.x},${termMenu.y} block=${termMenu.block} sel=${termMenu.selection} held=${termMenu.held}` : 'none'), shownBecause: () => shownBecause, handedKeyboardOnShow: () => handedKeyboardOnShow, comeBack: (want?: { box: string; place: string; own?: string; ownColour?: number; front?: boolean }[]) => {
        // The lab's way in to the one thing a start does by itself. The list is handed in rather than waited
        // for, because what is written down is written a few seconds after tabs come and go and a probe that
        // raced that would be about the wait and not about the reopening.
        if (want && boxes) boxes.lastTabs = want;
        cameBack = false;
        openWhatWasOpen();
      }, watchFirstVisits: (watch: ((v: { addr: string; user: string; hostKey: string; password: string; command: string }) => Visited) | null) => void (labWatchesVisits = watch), settingsToTabs: () => {
        // The lab's own way of putting the open tabs back on the settings as they are written now, which is what
        // a layout made the default does for them; it changes nothing that is written down.
        for (const t of tabs.values()) sendTo(t.view, CH.tabSettings, { paneSize: paneSizeOf.get(t.id) ?? boxes?.settings.paneSize ?? 1, columns: boxes?.settings.columns ?? {}, columnsOff: boxes?.settings.columnsOff ?? [], rules: colourRules, folder: folderOf.get(t.id) ?? '', termZoom: boxes?.settings.termZoom ?? 0, filesShare: boxes?.settings.filesShare ?? 0 });
      }, dragsAsked: () => dragsAsked, dragIcon: () => lastDragIcon,
        // The lab can say a line on the status row, so a picture of what that line looks like over the
        // window is a picture of the real thing with real words going through the real path.
        say: (text: string, bad: boolean, loud = false) => {
          says(text, bad, loud);
          tellShell();
        }, transfersOn: (tab: number) => [...coming.keys()].filter((k) => k.startsWith(`${tab}:`)).length + [...sendingNow.keys()].filter((k) => k.startsWith(`${tab}:`)).length, canDrag: (tab: number) => [...draggable.keys()].filter((k) => k.startsWith(`${tab}:`)).length, keyPassphrase: (p: string) => {
        if (!keyFile) return;
        keyFile.passphrase.fill(0);
        keyFile.passphrase = Buffer.from(p, 'utf8');
        return tryKeyFile();
      }, kind, mode: SELFTEST, meter, pace, forcePace: (share: number | null) => {
        pace.force(share);
        lookPace();
      }, win, dist: DIST, harden, newView: (partition: string) => {
        const ses = session.fromPartition(partition, { cache: false });
        harden(ses);
        return new WebContentsView({ webPreferences: viewPrefs(ses, 'preload-shell.js', false) });
      } });
    } else {
      await shellLoaded;
    }
  });
}

export type { Tab };
