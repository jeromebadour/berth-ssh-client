import type { BoxDraft, Place } from './boxes';

// The whole list of messages a view may exchange with main. A message not listed here does not exist.
// Views get no Node and no Electron object: each preload exposes only the functions below.

export const CH = {
  tabInput: 'tab:input', // tab view to main: bytes typed (Uint8Array, at most INPUT_MAX)
  tabOutput: 'tab:output', // main to tab view: bytes for the terminal
  tabState: 'tab:state', // main to tab view: its engine's state
  // main to the front tab view: the one line the window has to say, drawn over the terminal. It is said in
  // the tab's own view and not on the window's surface, because that surface lies UNDER the tab views
  // whenever no dialog is open: a line drawn there was painted behind his terminal and he never saw one.
  tabSaid: 'tab:said',
  shellCmd: 'shell:cmd', // shell view to main: new, select or close a tab
  shellState: 'shell:state', // main to shell view: the tabs and their states
  tabShown: 'tab:shown', // main to tab view: you were just brought to the front, or put behind another tab
  tabLink: 'tab:link', // tab view to main: Ctrl+click on an address its box printed
  tabPaste: 'tab:paste', // main to tab view: put this text in, as a paste (main read the clipboard itself)
  tabPasteMode: 'tab:paste-mode', // tab view to main: whether its box asked for protected paste
  tabPaneSize: 'tab:pane-size', // tab view to main: the size he set this tab's file list to, so it comes back
  tabFolder: 'tab:folder', // tab view to main: the folder this tab's list is standing in, so it comes back
  tabLayout: 'tab:layout', // tab view to main: make what this tab looks like what every tab opens as
  tabAgain: 'tab:again', // main to tab view: this is a new session on the same box, from here on
  tabReopen: 'tab:reopen', // tab view to main: open a new session now, or stop the one that is coming
  tabPace: 'tab:pace', // main to tab view: the share of its time a tab behind may spend on output (1: all of it)
  tabBanner: 'tab:banner', // main to tab view: the box's sign-in text, for the terminal only
  tabTaken: 'tab:taken', // tab view to main: output bytes taken in all (a number)
  tabResize: 'tab:resize', // tab view to main: the terminal's size in cells (two numbers)
  tabCopy: 'tab:copy', // tab view to main: text selected in the terminal, for the clipboard (plain text, size-limited)
  // The tab's own file browser, on the box's files. Its asks and the pages that answer them: a listing arrives
  // a page at a time, so a folder of thousands of files is drawn as it is read.
  tabFileAsk: 'tab:file-ask', // tab view to main: list this folder, say what this path is, or stop an ask
  // A file dragged in from Windows and dropped on a tab's file browser. The paths are resolved by that
  // tab's preload, never by its page: a page may not name a file on this PC (plan B2.7), and a File a
  // page made for itself has no path at all, so this channel can only ever carry something the system
  // really dropped on the window.
  tabDropped: 'tab:dropped', // tab preload to main: these paths were dropped into this folder
  tabDoing: 'tab:doing', // tab view to main: waiting at a prompt, running something, or it cannot tell, and whether something is typed there
  tabWhole: 'tab:whole', // main to tab view: select the whole terminal and copy it (Ctrl+Shift+A)
  tabFind: 'tab:find', // main to tab view: open the terminal's find field (Ctrl+Shift+F)
  tabBell: 'tab:bell', // tab view to main: the box rang the terminal's bell
  tabPinFolder: 'tab:pin-folder', // tab view to main: pin or unpin a folder on this tab's box
  tabSaveAsk: 'tab:save-ask', // main to tab view: hand over the whole terminal to be saved as a file (Ctrl+Shift+S)
  tabSave: 'tab:save', // tab view to main: text to put in a file he picks, and what it is (plain text, size-limited)
  tabFilePage: 'tab:file-page', // main to tab view: one page of an answer, saying which ask it belongs to
  tabDrag: 'tab:drag', // tab view to main: a file this tab brought over is being dragged out, named by its ask
  tabDragAll: 'tab:drag-all', // tab view to main: several of them at once, each named by its ask
  tabSettings: 'tab:settings', // main to tab view: the settings a tab needs: how big its list starts, and its columns
  tabColumns: 'tab:columns', // tab view to main: a column of its file list was dragged to this width
  // The terminal's own right-button menu. Main's `context-menu` event is the only thing in Berth that can
  // start a paste, and it carries no modifier and no idea what is under the pointer, so main asks the view
  // what the press landed on and the view answers within a moment. A press that asked for a menu opens one
  // on the window's own surface, where the press on Paste is one main sees itself; anything else, and no
  // answer at all, pastes, which is what a right press in a terminal has always done here (plan B2.7, B3).
  tabRightClick: 'tab:right-click', // main to tab view: a right press main saw; say what it landed on
  tabRightClickWas: 'tab:right-click-was', // tab view to main: 'menu', 'paste' or 'none', and what a menu could offer
  tabCopyAsk: 'tab:copy-ask', // main to tab view: hand over what is selected now, for the clipboard
  tabClear: 'tab:clear', // main to tab view: clear this terminal
  tabUnselect: 'tab:unselect', // main to tab view: he came back to the window, so the selection goes (F10)
  tabBlockAsk: 'tab:block-ask', // main to tab view: the block the right press was on, asked for one of its four
  meterReport: 'meter:report', // any view to main: its worst numbers since the last report (numbers only)
  meterFrame: 'meter:frame', // any view to main: I have painted (the first frame, or the one after tab:shown)
  // The password. Shell view only: it is the one screen that exists before unlock (plan B2.4).
  gateState: 'gate:state', // main to shell view: where the lock is
  gateCreate: 'gate:create', // shell view to main: the first password (Uint8Array), to make the list
  gateUnlock: 'gate:unlock', // shell view to main: the password (Uint8Array)
  gatePickBackup: 'gate:pick-backup', // shell view to main: open the system's folder chooser for the backup folder
  gatePickRestore: 'gate:pick-restore', // shell view to main: open the system's file chooser for a backup to restore
  gateUsePrevious: 'gate:use-previous', // shell view to main: restore from the copy saved before this one
  gateForgetRestore: 'gate:forget-restore', // shell view to main: put the chosen backup aside and choose again
  gateRestore: 'gate:restore', // shell view to main: the chosen backup's password (Uint8Array)
  gateChangePassword: 'gate:change-password', // shell view to main: a new password for the list he is already in (Uint8Array)
  // The passphrase of a chosen key file (plan O1). Its own channel, as every password has: it travels as raw
  // bytes, is used at once and is wiped, and is never part of a command a view builds.
  keyPassphrase: 'key:passphrase', // shell view to main: the passphrase (Uint8Array)
} as const;

// A password is at least this many characters (counted as the key process counts them) and at most this many bytes.
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX_BYTES = 1024;

export type GatePhase =
  | 'starting' // the key process has not answered yet
  | 'create' // no list yet: the first start
  | 'locked' // a list is there: the password opens it
  | 'working' // a password is being worked on (about a second, on purpose)
  | 'unlocked'
  | 'damaged' // the list cannot be read; detail says how
  | 'fault'; // the key process is not there; detail says why

export interface GateState {
  phase: GatePhase;
  wrong: boolean; // the last password was wrong
  waitMs: number; // how long, from when this was sent, until the next password is looked at
  backupDir: string; // create: where backups will be written
  backupOk: boolean; // create: that folder can be written to
  detail: string;
  hasPrevious: boolean; // damaged: the copy saved before this one is there
  restoreFrom: string; // damaged: the backup chosen to be opened, as main knows it; '' until one is chosen
}

export const INPUT_MAX = 64 * 1024;
// How much of a tab's window across the file pane may take, as a share: the grip's two ends, and the bounds a
// layout made the default is held to.
export const FILES_LEAST = 0.14;
export const FILES_MOST = 0.62;
export const COPY_MAX = 4 * 1024 * 1024; // characters a tab may put on the clipboard at once
// Characters a tab may hand over for a file at once. A terminal holds 30,000 rows, so the whole of one is
// well inside this; what it holds off is a page handing main something no person ever typed or read.
export const SAVE_MAX = 8 * 1024 * 1024;
export const TABS_MAX = 12;

export type EngineState = 'starting' | 'ready' | 'not-answering' | 'gone';

// Where a tab's link to its box stands. Every word in it comes from a fixed list or is a number, except
// detail, ours and theirs: those may hold text a box sent, and are shown only escaped and marked as the box's.
export type LinkPhase = 'none' | 'connecting' | 'key-exchange' | 'signing-in' | 'up' | 'ended';
export const LINK_CAUSES = ['refused', 'unreachable', 'timed-out', 'weak-offer', 'identity-changed', 'sign-in-failed', 'no-signature', 'reset', 'closed-by-box', 'silent-too-long', 'cancelled', 'protocol', 'no-shell', 'no-tmux', 'shell-exited'] as const;
export interface LinkInfo {
  phase: LinkPhase;
  cause: string; // ended: one of LINK_CAUSES
  endedIn: string; // ended: the phase it happened in
  detail: string;
  what: string; // a weak offer: which list
  ours: string[];
  theirs: string[];
  shownFingerprint: string; // identity-changed: what the box showed in place of the pinned identity
  keyExchange: string; // up: what was agreed
  cipher: string;
  postQuantum: boolean;
  silentSinceMs: number; // up: 0, or when the silence began (the link is kept)
  rttMs: number; // up: the last round trip, -1 before the first
  waitingOnWindow: boolean; // the box is made to wait for this window
  exitStatus: number; // the shell's exit status, -1 while unknown
  droppedBytes: number; // typed bytes the engine could not keep for the box (it was silent too long): never hidden
  fault: string; // the id of the line in the local log for the failure that ended it, or empty: main's own
  // Berth's key, put on in a sign-in made with the box's password (G1): '' not asked, 'on' put on and proved
  // by signing in with it alone, 'failed' with why in keyDetail. Where it went and on what system, for saying.
  keyOn: '' | 'on' | 'failed';
  keyDetail: string;
}
export const NO_LINK: LinkInfo = { phase: 'none', cause: '', endedIn: '', detail: '', what: '', ours: [], theirs: [], shownFingerprint: '', keyExchange: '', cipher: '', postQuantum: false, silentSinceMs: 0, rttMs: -1, waitingOnWindow: false, exitStatus: -1, droppedBytes: 0, fault: '', keyOn: '', keyDetail: '' };

// Which box a tab is on, for its label. Null for the skeleton's tab with no box (the self-test's).
export interface TabBox {
  id: string;
  name: string;
  colour: number;
  place: string;
  addr: string; // host:port, for the tab to say what it connected to
  user: string;
  folder: string; // the place's folder, or the box's starting folder
  pinType: string; // 'ED25519' or 'RSA': the kind of identity pinned for this box
  keepsRunning: boolean; // a tmux place: what runs in it survives a link that is truly gone (plan B2.5, line 2)
  pinned: string[]; // the folders he pinned on this box, newest first (his, per box, 2026-11-20)
  // The folders every tab on this box has been in, newest first: what the caret drops besides this tab's own
  // trail, as MobaXterm's path list is one history and not one per tab (his, 2026-12-22: a fresh tab's
  // drop was empty and read as the caret not working).
  been: string[];
}

export interface TabInfo {
  id: number;
  own: string; // what he called this tab; empty when it goes by its box and place
  ownColour: number; // the colour he gave it, 1 to BOX_COLOURS; 0 when it goes by its box's colour
  againAt: number; // when a new session opens by itself (ms since the epoch); 0 when none is coming
  state: EngineState;
  cause: string; // why it is gone, in plain words; empty otherwise
  box: TabBox | null;
  link: LinkInfo;
  // What this tab's terminal is doing, as the tab itself reads this box's prompt: 'idle' waiting at a
  // prompt, 'running' with something in it, 'unknown' when the prompt could not be learned. A reading aid,
  // never a proof (plan A5), and what the mark on a background tab is drawn from.
  doing: 'unknown' | 'idle' | 'running';
  // A tab that is not in front and has something to say: something finished in it (with how long it took),
  // or it printed while nobody was looking. Both are cleared the moment the tab is looked at.
  finishedMs: number; // 0 when nothing finished unseen
  unseen: boolean; // it printed while this tab was not in front
}

// A box as the shell may draw it: no key, nothing secret. The identity is told only once it is pinned.
export interface BoxView {
  id: string;
  name: string;
  colour: number;
  host: string;
  port: number;
  user: string;
  folder: string;
  places: Place[]; // each with its folder, so Edit box shows what a place really is
  pinned: boolean;
  pinFingerprint: string;
  pinType: string; // 'ED25519' or 'RSA' once pinned
  pinnedAt: string;
}

// The one first-connection check open in a dialog. What the box showed is in it only after a paste was compared.
export interface CheckShown {
  boxId: string;
  name: string;
  addr: string;
  block: string; // the one block to run on the box, with its key in it
  step: 'idle' | 'reaching' | 'reached' | 'unreachable' | 'match' | 'mismatch';
  phase: string;
  cause: string;
  detail: string;
  what: string;
  ours: string[];
  theirs: string[];
  shownType: string;
  shownFingerprint: string;
  pasted: string[];
  askedAt: string[]; // when the box was asked (UTC), the latest last
}

// The first visit (decision O2). It never carries a password: what is typed goes straight to main and is not
// kept, so there is nothing here to leak into a window's state or into a picture of it.
// The one question a box is waiting on (H1): its Trust, or its sign-in. `tab` is the tab it belongs to, or 0 for
// a box that has no tab yet, which then has an entry of its own on the strip.
export interface AskShown {
  box: string;
  name: string;
  colour: number;
  what: 'trust' | 'sign-in';
  tab: number;
}

export interface FirstVisitShown {
  box: string; // the box's id
  name: string; // and its name, for the screen
  user: string;
  addr: string;
  phase: '' | 'asking' | 'visiting' | 'answering' | 'proving' | 'done' | 'failed';
  said: string; // what the box printed back, escaped and capped: a box's own words
  error: string; // why it did not work, in one word from a written list
  detail: string;
  // The box asked its own questions at sign-in: a code from a phone, or a question of its own. These are
  // the box's own words, escaped and capped, shown on this one screen and nowhere else. `show` says whether
  // the box wants that answer seen as it is typed; an answer the box wants hidden is a password's twin and
  // is drawn as one.
  asked: { question: string; show: boolean }[];
}

export interface ShellState {
  tabs: TabInfo[];
  active: number; // tab id, or 0 for none
  boxes: BoxView[];
  boxesFault: string; // the boxes in the list could not be read: said, never guessed at
  check: CheckShown | null;
  added: { req: number; ok: boolean; id: string; error: string; fields: Record<string, string> } | null;
  done: string; // the last thing done, for the status line; empty for nothing yet
  paste: PasteShown | null; // the one paste waiting to be looked at before it is sent
  termMenu: TermMenuShown | null; // the terminal's right-button menu, drawn by the window because one line of it pastes
  // When the last word on the status line was said, as milliseconds since the epoch, or 0 when nothing has
  // been said yet. His own rule for his console: a line saying what happened carries the time it happened,
  // or there is no telling it from one an hour old (2026-11-18, what the two windows side by side turned up).
  doneAt: number;
  // Whether the last thing done went wrong. The status line says what happened and the footer is where it
  // has always been said, but a line in a footer is a line he has to go and read: he asked for the same
  // words to come up over the window and go away by themselves (2026-11-26). Which colour and which glyph
  // it comes up in is not guessed from the words: whoever set the line says so.
  doneBad: boolean;
  link: LinkAsked | null; // the one address a box printed, waiting to be looked at before anything opens
  maximized: boolean; // the window fills the screen: the restore glyph is shown in place of the maximize one
  closing: ClosingAsked | null; // the window was asked to close while sessions are open: what would end
  keyFile: KeyFileChosen | null; // a key file chosen for the box being added (plan O1)
  replacing: ReplaceAsked | null; // a file is already where one is being sent: what is there, and what is coming
  replacingMany: ReplaceManyAsked | null; // several of a batch are already there: asked once, for all of them
  firstVisit: FirstVisitShown | null; // decision O2: the one screen that ever asks for a box's own password
  land: LandShown | null; // Berth's own folder chooser (F6), for a download or for Settings
  // H1 (2026-12-22): Trust or the sign-in for one box, kept in that box's tab instead of over the window.
  ask: AskShown | null;
  askFront: boolean; // it is the thing in front; false while he is in another tab
  moba: MobaImport | null; // the MobaXterm session file he chose, read and waiting for him to tick rows
  settings: AppSettings; // what the app remembers about itself; the defaults until the list is open
  settingsOpen: boolean; // the settings are on screen
  downloadsNow: string; // where downloads land as things stand, default or chosen: the folder, written out
  // The morning: what was open when he last used the app, offered to open again. It is there only while no
  // tab is open at all, because once he has opened one the morning is over and the offer is in the way.
  // The list is open and this state is the real one. Until it is true the window knows nothing of his boxes,
  // so the screen that offers them draws nothing to press: a button drawn from a state the app does not have
  // yet is a button that moves out from under the press when the real state lands.
  ready: boolean;
}

// Berth's own folder chooser (F6, his, 2026-12-22). The folders live in main: the window is told names, kinds
// and where each row sits in the tree, and answers with a row's place in that list, never a path (plan B2.7).
export type LandKind = 'folder' | 'drive' | 'cloud' | 'known';
export interface LandRow {
  name: string;
  kind: LandKind;
  glyph: string;
  runs: boolean[]; // for each level above it, whether a line still runs down past this row
  last: boolean; // the last in its own folder: its line ends in a corner, not a tee
  open: boolean;
  more: boolean; // something may be inside: a chevron is drawn
  here: boolean;
  group: 0 | 1; // 0 the known folders, 1 the drives
  fault: string; // why it could not be listed, or empty
}
export interface LandShown {
  purpose: 'download' | 'settings';
  title: string;
  path: string; // where it stands, written out for the field
  rows: LandRow[];
  always: boolean; // the tick: download here from now on, with nothing asked
  naming: boolean; // a new folder's name is being typed
  fault: string; // the last thing that went wrong, said under the field, or empty
  seq: number; // counts every change, so the window can tell a new answer from an old one
}

// Sending a file where a file of that name already is. Replacing one on a box cannot be undone from here, so
// Berth asks first and puts both files in front of the person rather than taking one press for it
// (BUILD-RULES 2.20). Keeping what is there has the focus.
export interface ReplaceAsked {
  tab: number;
  box: string;
  folder: string; // the folder on the box, as the box names it
  name: string; // the name both files have
  bytes: number; // what is on the box now
  changed: number; // when it last changed, as the box says (seconds)
  sendingBytes: number; // what would go in its place
}

// Several files of one send are already on the box. Asked once, before any of them moves, rather than once
// per file as they are met (his, 2026-12-06: "REplace items it asks for repalce X files in one go not
// indvidually"). The destination is listed once before the batch starts, so the count is known up front and
// he is told it, which is the part a per-file question can never do.
export interface ReplaceManyAsked {
  tab: number;
  box: string;
  folder: string; // the folder on the box, as the box names it
  names: string[]; // every name that is already there, in the order they were chosen
  sending: number; // how many files the send holds in all, clashing or not
}

// His own MobaXterm session list, read and put in front of him to pick from. Paths live in main alone: a
// view is told a session's name, who it signs in as and where, and what Berth found for its key, never a
// file on this PC (plan B2.7, the same rule the key chooser follows).
export interface MobaImport {
  file: string; // the file's own name, not its path
  rows: MobaRow[];
  reading: boolean; // the keys are still being opened
  adding: boolean; // the ticked rows are being added now
  fault: string; // why the file cannot be used at all; empty when it can
  done: string; // what came of the adding, once it has run
}

export interface MobaRow {
  n: number; // its place in the file, which is how a tick names it
  name: string; // what he called it in MobaXterm
  folder: string; // the bookmark folder it sat in; empty at the top level
  who: string; // user@host:port, as it would sign in
  // ready: its key opened and comes with it. locked: the key needs a passphrase. none: no key file was
  // found, so Berth would make one, and the box's own line has to be run on the box before it opens.
  key: 'ready' | 'locked' | 'none';
  // Whether MobaXterm's own store holds an identity for this address that checked out against the
  // fingerprint it kept. A box that comes across with one opens without being asked to prove itself again.
  known: boolean;
  already: boolean; // a box of his is already on that address as that user
}

// A key file the person chose for the box being added. Its bytes live in main alone and are never told to a
// view: what a view learns is the file's name, the public half of the key inside it, and what is in the way.
export interface KeyFileChosen {
  name: string; // the file's own name, not its path
  publicKey: string; // the public half, once the file has opened; empty until then
  keyType: string; // the kind of key it is, as SSH names it; empty until then
  fingerprint: string; // SHA256:..., worked out by main from the key's own bytes; empty until the file opens
  needsPassphrase: boolean; // the file has a passphrase and none, or the wrong one, has been given
  wrongPassphrase: boolean; // one was given and it did not open the file
  fault: string; // why the file cannot be used at all; empty when it can
}

// Closing the window while sessions are open. Berth asks first and names what would go, rather than ending them
// on one press (BUILD-RULES 2.20); nothing is closed until the answer comes back.
export interface ClosingAsked {
  live: { id: number; box: string; place: string; words: string }[]; // the sessions that would really end
  idle: number; // the other tabs open, which have nothing to lose
  // Files on their way to or from a box right now. This is the one thing closing actually destroys, and the
  // question never mentioned it: it named sessions, which mostly come back, and said nothing about the
  // transfer that does not.
  moving: { id: number; box: string; what: string }[];
  // Places that keep running: their work is in tmux on the box and survives the window closing, which is
  // the whole reason they exist. They were counted in the number as though they were being thrown away.
  keeps: number;
}

// An address a box printed, Ctrl+clicked, and shown whole before anything opens (plan B2.7). A box can print
// anything, so the address is Berth's to show and the person's to allow; the app itself opens nothing.
export interface LinkAsked {
  tab: number;
  box: string;
  place: string;
  url: string;
  host: string; // its host alone, which is what decides where it really goes
  scheme: string;
}

// The terminal's menu, as the window draws it. Where the press landed is in the window's own coordinates,
// and what the menu may offer is what the terminal really has: nothing in it is a line that cannot be used
// (BUILD-RULES 2.8).
export interface TermMenuShown {
  tab: number;
  box: string;
  x: number;
  y: number;
  selection: boolean; // something is selected in it, so Copy has something to copy
  held: boolean; // the terminal holds something, so Select all, Save output and Clear have something to act on
  // The press was on one command's own mark, so the menu is about that command and nothing else. The mark
  // is Berth's own drawing rather than the box's text, which is why a plain press on it opens this and a
  // plain press anywhere else in the terminal still pastes.
  block: boolean;
}

// A paste of more than one line, shown before it is sent: its own lines, and what in it cannot be seen by
// looking (plan B3). The text itself is main's; the shell only draws it and says yes or no.
export interface PasteShown {
  tab: number;
  box: string; // the box it would go to, by name
  place: string;
  lines: string[];
  endsWithLineEnding: boolean;
  odd: { line: number; at: number; what: string; shown: string }[];
  cut: boolean;
  controlsRemoved: number;
  protectedPaste: boolean; // the box asked for protected paste, so a shell can tell it was pasted
}

export type ShellCmd =
  | { op: 'new' } // the skeleton's tab with no box: the self-test's
  | { op: 'select'; id: number }
  | { op: 'close'; id: number }
  // What he calls one tab, and the colour he gives it. A name of '' puts it back to its box and place,
  // a colour of 0 back to its box's own. Both are saved with the tabs the morning offers to open again.
  | { op: 'nameTab'; id: number; name: string; colour: number }
  | { op: 'open'; box: string; place: string } // a tab on a pinned box, in one of its places or its starting folder
  | { op: 'overlay'; on: boolean } // a menu or dialog is open: the shell must be above the tabs
  | { op: 'addBox'; req: number; draft: BoxDraft } // a new box: its key is made and it goes straight to its check
  | { op: 'editBox'; req: number; box: string; draft: BoxDraft } // save what changed about a box
  | { op: 'forgetIdentity'; box: string } // a rebuilt box: forget the identity pinned for it
  | { op: 'removeBox'; box: string } // delete a box: it and its key go together
  | { op: 'check'; box: string } // open the first-connection check for a box, and ask it who it is
  | { op: 'paste'; box: string; text: string }
  | { op: 'openLink' } // the address being shown: open it in the browser
  | { op: 'dropLink' } // the address being shown: open nothing
  | { op: 'sendPaste' } // the paste being shown: send it to its box
  | { op: 'dropPaste' } // the paste being shown: send nothing
  // One line of the terminal's menu was pressed, on the window's own surface, so main saw the press itself.
  | { op: 'termMenu'; line: 'copy' | 'paste' | 'all' | 'save' | 'clear' | 'blockCommand' | 'blockBoth' | 'blockSave' }
  | { op: 'shutTermMenu' } // the terminal's menu went without a line being pressed
  | { op: 'trust'; box: string } // pin the identity that matched, then open a tab on the box
  | { op: 'trustThenVisit'; box: string } // pin it, then open the first visit (decision O2) instead of a tab
  | { op: 'closeCheck'; box: string }
  | { op: 'copyIdentity'; box: string; which: 'linux' | 'windows' } // what to run on the box to compare its identity
  // A tab dragged along the strip to another place in it, as a browser's tabs move. `before` is the tab it
  // is to sit in front of, or 0 for the end of the strip. Main owns the order, so the view asks and main
  // decides; the groups the strip draws are read off that order and re-form themselves.
  | { op: 'moveTab'; id: number; before: number }
  | { op: 'window'; do: 'minimize' | 'maximize' | 'close' } // the window's own three buttons, which Berth draws
  | { op: 'closeApp' } // the asking answered: close for real, ending the sessions named
  | { op: 'askFront' } // H1: the box's Trust or sign-in, waiting on the strip, brought back in front
  | { op: 'firstVisit'; box: string } // decision O2: open the one screen that ever asks for a box's password
  | { op: 'firstVisitGo'; box: string; password: string; useKey: boolean } // sign in with it; and, ticked, put Berth's key on that box
  | { op: 'firstVisitAnswers'; box: string; answers: string[] } // the answers to a box's own questions at sign-in
  | { op: 'firstVisitClose' } // the screen is closed; nothing is kept
  | { op: 'settings'; show: boolean } // open or close the settings; nothing is changed by opening it
  | { op: 'pickDownloads' } // choose where downloads land: main opens Berth's own chooser
  | { op: 'askDownloads' } // ask where each download lands again, after "Always download here"
  | { op: 'land'; do: 'pick' | 'toggle' | 'open' | 'shut'; at: number } // a row of the chooser, by its place in the rows it was told
  | { op: 'land'; do: 'type'; text: string } // the path he typed: moves the chooser there, if it is a folder
  | { op: 'land'; do: 'always'; on: boolean }
  | { op: 'land'; do: 'naming'; on: boolean } // New folder pressed, or its name put away
  | { op: 'land'; do: 'name'; text: string } // the new folder's name, made inside where it stands
  | { op: 'land'; do: 'go' | 'cancel' }
  | { op: 'defaultDownloads' } // put the download folder back to Berth's own default
  | { op: 'paneSize'; size: number } // how big the list's text starts in a new tab
  | { op: 'keepApp' } // the asking answered: keep everything open
  | { op: 'pickMobaFile' } // open the system's file chooser for a MobaXterm session file to read
  | { op: 'dropMobaImport' } // the session list is put aside; nothing is added
  | { op: 'mobaPassphrase'; text: string } // a passphrase to try against every locked key in that list
  | { op: 'importBoxes'; pick: number[] } // add these rows of that list as boxes, in the order they are in
  | { op: 'pickKeyFile' } // open the system's file chooser for a key file to bring in (plan O1)
  | { op: 'dropKeyFile' } // the chosen key file is put aside; the box gets a key Berth makes
  | { op: 'replaceFile' } // the file being sent may go in over the one on the box
  | { op: 'keepFile' } // the file on the box is left exactly as it is, and nothing is sent
  | { op: 'replaceMany' } // every clashing file of this send goes in over the one on the box
  | { op: 'keepMany' } // every one of them is left as it is, and the rest of the send still goes
  | { op: 'cancelMany' }; // nothing of this send moves at all

// What a view may tell the meter: numbers only, in milliseconds.
// The slowest reaction also says where its time went, so that a slow one can be explained and not guessed at:
//   reactionKind       which kind of event it was, as its place in REACTION_KINDS
//   reactionWaitMs     from the event reaching the page to its handlers starting (the page was busy)
//   reactionHandlerMs  inside the handlers
//   the rest of reactionMs is the wait for the next painted frame
export interface ViewNumbers {
  longTaskMs: number;
  reactionMs: number;
  reactionKind: number;
  reactionWaitMs: number;
  reactionHandlerMs: number;
}

// The events that are a click or a key, which is what the promise is about (plan A1, B8). A fixed list: a view
// names an event by its place here, never by a text of its own. The pointer merely passing over a view (enter,
// leave, over, out) is not in it: nobody pressed anything, and a view that has just been hidden gets one of those
// with no frame left to answer it.
export const REACTION_KINDS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu', 'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend'] as const;

export interface TabPort {
  readonly sandboxed: boolean;
  send(bytes: Uint8Array): void;
  onOutput(cb: (bytes: Uint8Array) => void): void;
  onState(cb: (info: TabInfo) => void): void;
  // The one line the window has to say, to be drawn over this tab's terminal while it is the tab in front.
  onSaid(cb: (said: { text: string; at: number; bad: boolean }) => void): void;
  onShown(cb: (front: boolean) => void): void; // brought to the front, or put behind another tab
  onPace(cb: (share: number) => void): void; // how much of its time a tab behind may spend on output
  onAgain(cb: () => void): void; // a new session has begun on the same box
  onPaste(cb: (text: string) => void): void; // put this text in, as a paste
  onRightClick(cb: () => void): void; // main saw a right press on this view: say what it landed on
  // 'none' is the answer when the press was not on the terminal at all: the file pane's own menu answers
  // for its rows, and a press on a grip, a pane's head or its foot means nothing, so nothing should happen.
  rightClickWas(what: 'menu' | 'paste' | 'none', selection: boolean, held: boolean, block: boolean): void;
  onBlockAsk(cb: (what: 'command' | 'command-and-output' | 'output-to-file') => void): void;
  onCopyAsk(cb: () => void): void; // hand over what is selected now, for the clipboard
  onClear(cb: () => void): void; // clear this terminal
  onUnselect(cb: () => void): void; // he came back to Berth from another window: the selection goes (F10)
  pasteMode(protectedPaste: boolean): void; // its box asked for protected paste, or stopped asking
  reopen(now: boolean): void; // now: open a new session at once; otherwise: stop the one that is coming
  onBanner(cb: (bytes: Uint8Array) => void): void; // the box's sign-in text: for the terminal only
  files(ask: FileAsk): void; // ask the box's files for something
  // Files dropped on this tab from Windows. The page hands over what the drop gave it and the folder on
  // the box they are for; the preload works out where each one lives on this PC and tells main. The page
  // never learns a path, and a File it made itself has none, so it cannot name a file of its own
  // choosing. Answers how many of them really had a path, so the pane can say when a drop was of
  // something that is not a file at all.
  dropped(files: readonly File[], folder: string): number;
  // What this tab's terminal is doing, as its own reading of this box's prompt sees it, and how long the
  // command that just finished took. It is used for the mark on a tab that is not in front and for the one
  // notification when something long ends; main writes every word of both (plan B2.7). A view that lies here
  // gains a wrong mark and nothing else.
  // typed: something is at the prompt and not yet run. A yes or a no and never the text, which never
  // leaves the view (plan B2.7). Main holds it so a paste that would run on arrival can be stopped before
  // it is glued onto a half-written command.
  doing(doing: string, finishedMs: number, typed: boolean): void;
  onWhole(cb: () => void): void; // main says Ctrl+Shift+A was pressed: select the whole terminal and copy it
  // Main says Ctrl+Shift+F was pressed: open the field that finds words in what the box has printed. The
  // key never reaches this page on its own, so no box can see it or make it happen.
  onFind(cb: () => void): void;
  // The box rang the bell. The view says only that it happened; what is said about it, and whether the tab
  // is marked, is main's, from main's own words and clock.
  bell(): void;
  // Pin or unpin a folder on this tab's box. The view asks; main decides whether the path is one a box
  // could have, writes it into the locked list and hands the box back with its folders on it. The view
  // never holds the list and never writes it.
  pinFolder(path: string, on: boolean): void;
  onSaveAsk(cb: () => void): void; // main says Ctrl+Shift+S was pressed: hand over the whole terminal to save
  // Text for a file. The view never names a file: it hands over what to write and what to call it in words,
  // and main asks him where it goes (the same rule the key file and the downloads folder follow, plan B2.7).
  save(text: string, what: string): void;
  onFilePage(cb: (page: FilePage) => void): void; // one page of an answer
  drag(ask: number): void;
  dragAll(asks: number[]): void; // several files this tab brought over, dragged out together // begin dragging out the file this tab's own ask brought over; a view names no path
  // `rules` is MobaXterm's own syntax definition, as text, read by main from the app's own folder. The
  // view never names a file (B2.7) and the page has no connect-src to fetch one with: it asks for the
  // colouring rules and main decides which file that is.
  paneSize(size: number): void; // he changed this tab's own list size: main writes it down with the tab
  // Everything about the tab he is looking at, to be what every tab opens as: the list's size, the
  // terminal's zoom and where the splitter sits. Main writes it down and tells every open tab, so what he
  // asked for happens in front of him rather than only in the next tab he opens.
  useThisLayout(layout: { paneSize: number; termZoom: number; filesShare: number }): void;
  folder(path: string): void; // this tab's list is standing here now: main writes it down with the tab
  onSettings(cb: (s: { paneSize: number; columns: AppSettings['columns']; columnsOff: AppSettings['columnsOff']; rules: string; folder: string; termZoom?: number; filesShare?: number }) => void): void;
  // A column of the file list was dragged to a new width: every tab is told, and the next one starts there.
  columns(widths: AppSettings['columns'], off: AppSettings['columnsOff']): void;
  resize(cols: number, rows: number): void;
  copy(text: string): void;
  link(url: string): void; // Ctrl+click on an address its box printed // selected text, offered for the clipboard: taken only from the tab in front of an active window
  taken(total: number): void; // how many output bytes this view has taken in all: the box sends ahead of this by a fixed amount at most
  meter(n: ViewNumbers): void;
  frame(): void;
}

export interface ShellPort {
  readonly sandboxed: boolean;
  cmd(c: ShellCmd): void;
  onState(cb: (s: ShellState) => void): void;
  onGate(cb: (g: GateState) => void): void;
  gateCreate(password: Uint8Array): void;
  gateUnlock(password: Uint8Array): void;
  gatePickBackup(): void;
  gatePickRestore(): void;
  gateUsePrevious(): void;
  gateRestore(password: Uint8Array): void;
  gateChangePassword(password: Uint8Array): void;
  keyPassphrase(passphrase: Uint8Array): void; // the passphrase of the chosen key file (plan O1)
  gateForgetRestore(): void;
  meter(n: ViewNumbers): void;
  frame(): void;
}


// What a tab may ask of its box's files, and what comes back. Every ask carries its own number, and every page
// says which ask it belongs to: a person moving quickly through folders leaves earlier listings still
// arriving, and the window keeps the newest and drops the rest.
export interface FileAsk {
  id: number;
  do: 'list' | 'stat' | 'space' | 'read' | 'get' | 'put' | 'hash' | 'delete' | 'trash' | 'cantrash' | 'restore' | 'empty' | 'cancel' | 'unqueue' | 'grab' | 'rename' | 'folder';
  name?: string; // restore: which thing in the trash to put back; rename and folder: the one name a person typed. Never a path
  which?: 'sha256' | 'md5'; // a hash asked for: which one. Only these two may ever be asked of a box
  path: string;
  // delete: remove it outright, for a disk that can hold no trash. The engine looks for a trash of its own
  // before it acts on this and refuses wherever one could have been made, so a window that asked the wrong
  // question cannot erase anything.
  forever?: boolean;
}

// One thing in a box's trash. The record lives on the box, inside the trash itself, so it survives this app
// being reinstalled: what a view is told here is only what to draw.
export interface Trashed {
  name: string; // what it is called inside the trash
  from: string; // the whole path it was deleted from
  when: number; // when it was deleted
  size: number;
  kind: string;
}

export interface FileRow {
  name: string;
  kind: 'file' | 'folder' | 'link' | 'pipe' | 'device' | 'socket' | 'unknown';
  size: number;
  mode: number;
  mtime: number;
  // Who owns it. The protocol carries the owner as a number alone; the name is only ever in the long form a
  // box prints for `ls -l`, so it is there when the box wrote that line in the usual shape and absent when it
  // did not. A window shows the name, falls back to the number, and shows nothing when the box said neither:
  // an owner of 0 is root, so a missing owner must never be drawn as one.
  owner?: string;
  uid?: number;
  hasid?: boolean;
}

// How many files one chooser may hand over to one box at a time. A person picking a folder's worth gets them
// all; a person who picked ten thousand by accident gets as many as this and a line saying the rest were
// left. Main holds to it and the window names it, so it is written once, here.
// What the app remembers about itself, beside the boxes, inside the same locked list. It is small on purpose:
// a setting exists here only when leaving it to a default would be wrong for him, never because an app of this
// kind usually has one (his own rule: no feature he does not use).
export interface AppSettings {
  downloads: string; // where everything brought over from a box lands; empty means the default folder
  // "Always download here" (F6): a download lands in `downloads` with nothing asked. Never true without a
  // folder of his own, so turning it on can never mean "the default, silently".
  downloadsAlways: boolean;
  paneSize: number; // how big the list's text starts in a new tab, as a share of its own size; 0 means 1
  // The terminal's zoom a tab opens at, as a percentage; 0 means the size it has always started at. The
  // list beside it already had one of these. He asked for it by pointing at a window and saying make it
  // the default (2026-11-23), which is a better way to choose a default than a number in a dialog.
  termZoom: number;
  // How much of the window across the file pane takes in a tab that opens, as a share; 0 means where a tab
  // has always started. It was left out of "Use this layout for every tab" until 2026-12-22, so the one
  // thing he could see differ between tabs was the one thing it did not carry (his: "a lie").
  filesShare: number;
  // How wide each column of the file list is, in pixels, for the columns he has dragged. A column he has
  // not touched is not in here at all and takes the width its contents ask for. Saved because a column he
  // set and found reset in the morning is a column he has to set again.
  columns: Partial<Record<'name' | 'size' | 'changed' | 'owner', number>>;
  // The columns he has turned off. Name is never in here: a list of files without their names is not a
  // list. Saved beside the widths, for the same reason: a column he turned off and found back in the
  // morning is a column he has to turn off again.
  // Which columns he turned off, and 'time', which is not a column but the clock inside Modified: a date
  // alone is what he wanted on a list of files changed days apart, and the hour is noise there. It is kept
  // in this same list because it is the same kind of thing, a part of the list he has switched off.
  columnsOff: ('size' | 'changed' | 'owner' | 'time')[];
}

export const SETTINGS_DEFAULT: AppSettings = { downloads: '', downloadsAlways: false, paneSize: 1, columns: {}, columnsOff: [], termZoom: 0, filesShare: 0 };

export const MOST_AT_ONCE = 64;

// How big a file may be and still be fetched by a press, so it can be dragged out of the window. Bigger than
// this is a download, with its own line and its own Stop. Written once, here, and read by both sides.
export const GRAB_MAX = 4 * 1024 * 1024;

export interface FilePage {
  id: number;
  rows?: FileRow[];
  done?: boolean;
  error?: string; // one word for why it stopped: no-such-file, denied, too-many, unsupported, no-answer, failed
  fault?: string; // the id of the line in the local log, for a failure that leaves nothing to act on: main's own
  // The whole of what went wrong, in the words of whatever said so: often a box's own, so it is shown as
  // text and never acted on, and it is capped and stripped by the engine before it ever gets here.
  detail?: string;
  where?: string; // a listing: the folder as the box itself names it
  space?: { total: number; free: number };
  attrs?: FileRow;
  data?: string; // a file being read: a piece of it, base64, in order from its start
  more?: boolean; // a file being read: it goes on past what Berth will read into a viewer
  // A file being brought over to the PC.
  got?: number; // bytes written to the PC so far
  of?: number; // how big the box says the file is
  landed?: string; // the name it was given on the PC, once it is really there
  mark?: string; // "checked", "changed" or "not-checked": what its hash proved
  markWhy?: string; // why it could not be checked, where it could not
  into?: string; // the folder everything brought over lands in; main's word, never a view's
  renamed?: string; // why the name it landed under is not the box's name for it
  replaced?: boolean; // a file sent to a box: it went in over a file that was already there
  there?: FileRow; // a file sent to a box: what is already at that name, when something is
  asking?: string; // a file sent to a box: it is waiting on a question about this name, and nothing is moving
  hash?: string; // a hash asked for: the box's own hash of the file
  which?: string; // a hash asked for: which one it is
  resumedAt?: number; // a transfer taken up again: how much of it was already there
  trashed?: Trashed; // a delete or a restore: the one thing that moved
  forever?: boolean; // a delete: it was removed outright, not moved into a trash
  noTrash?: boolean; // the answer to cantrash: this folder's disk can hold no trash at all
  trash?: Trashed[]; // what is in the trash now, newest first
  emptied?: number; // an emptying: how many things went
  freed?: number; // an emptying: how much they were holding
  // A listing or an emptying: how many things it could not read or could not remove. They are missing from
  // the list, or still sitting there past their days, and detail carries the box's own words for the first.
  stuck?: number;
  // A line from main for the status row, in main's own words. Used by a folder download, which is the one
  // thing in the pane that takes minutes and has to say where it has got to: the window cannot work that
  // out for itself, because the walk and the count live in main.
  note?: string;
  // A download of a whole folder rather than one file. It has no single name landing on this PC and no
  // single hash, so the words a file's ending is written in do not fit it: what it says at the end is the
  // note above, which main wrote, and the window does not try to work one out.
  folder?: boolean;
  openToOthers?: boolean; // the trash folder itself can be read by other accounts on this box

  alsoSending?: string; // more than one file was chosen: a transfer main began on its own, under this name
  droppedInto?: string; // this transfer began with a drop from Windows, into this folder on the box
  waiting?: number; // more than one file was chosen: how many are still waiting their turn
  tooMany?: number; // more than one chooser may hand over was chosen: how many were left behind
  unqueued?: number; // what was waiting to be sent was dropped: how many were dropped
  draggable?: boolean; // a download that landed: this ask's file is on the PC and can be dragged out of the window
  dragGone?: boolean; // a drag was asked for a file that is no longer in the download folder
  dragDone?: boolean; // the drag this window started has ended, wherever the hand let go
  carrying?: boolean; // this page belongs to a file fetched only so it can be dragged, not to a download
}
