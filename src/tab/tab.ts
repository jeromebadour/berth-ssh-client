// The tab's view: its terminal, its own file browser on the box's files, and where its link stands. It talks to main through the few functions of tabPort and to nothing else.
import { COPY_MAX, FILES_LEAST, FILES_MOST, SAVE_MAX, type TabInfo, type TabPort } from '../common/ipc';
import { painted, watchView } from '../common/meter-view';
import { ending } from '../common/link-words';
import { forBox } from '../common/paste';
import { Blocks } from './blocks';
import { drawChrome, folded, type Chrome } from './chrome';
import { glyph, makeAsker, startFiles } from './files';
import { startViewer } from './viewer';
import { clock } from './states';
import { openTerminal, type Term } from './term';

declare global {
  interface Window {
    tabPort: TabPort;
    berthTerm: Term & { policyFaults(): string[]; pace(): { front: boolean; share: number; rested: number; taken: number; waiting: number } }; // read by the lab's self-test, which runs in main
    // The shape this pane draws for a name, read by the lab's self-test. A glyph name the pane does not know
    // is not an error anywhere: it quietly draws the question mark. The probe that sweeps every menu for one
    // asks here what the pane draws when it does not know a name, rather than holding a copy of that shape,
    // which would pass the day the shape changed.
    berthGlyphPath: (name: string) => string;
    // Why this tab is or is not drawing blocks, read by the lab. A tab that draws none looks exactly like a
    // tab whose blocks are broken, and the reasons it can draw none are all quiet ones: no colour read for
    // its box yet, a prompt it never learned, a reading that stopped. Each of them is a number here.
    berthSlowOpen: (ms: number) => void;
    berthBlockRows: () => Array<{ id: number; row: number; now: number; width: number; line: string; above: string }>;
    berthBlocks: () => { hue: string; marks: number; drawn: number; prompts: number; gaveUp: boolean; seenRow: number; held: number; fault: string; shapeFault: string; doing: string; typed: boolean; shape: boolean };
  }
}

// Anything this page's content policy refuses is counted, from the first line: there must be none.
const policyFaults: string[] = [];
document.addEventListener('securitypolicyviolation', (e) => void policyFaults.push(`${e.effectiveDirective} at line ${e.lineNumber}, column ${e.columnNumber}`));

const port = window.tabPort;
const state = document.getElementById('state') as HTMLDivElement;
const host = document.getElementById('term') as HTMLDivElement;
const chromeAt = document.getElementById('chrome') as HTMLDivElement;
const signInAt = document.getElementById('signin-at') as HTMLDivElement;
const linkAt = document.getElementById('link-at') as HTMLDivElement;

const term = openTerminal(host, {
  typed: (bytes) => {
    // Typed bytes go out in pieces main will take.
    for (let at = 0; at < bytes.byteLength; at += 32 * 1024) port.send(bytes.subarray(at, at + 32 * 1024));
  },
  selected: (text) => port.copy(text),
  // A selection that came to nothing. Main cannot know about it, because nothing was sent: it is the one
  // place a copy can fail without main ever hearing, which is why it was the last silence left.
  nothingToCopy: () => port.copy(''),
  link: (url) => port.link(url),
  // The bell is handed straight to main and nothing is drawn here for it. What a box did is said in the one
  // place Berth says what happened, and a tab he is not looking at is marked there, as it is for a command
  // that finished behind him. Nothing in the page decides any of that.
  bell: () => port.bell(),
});
window.berthGlyphPath = (name) => glyph(name).querySelector('path')?.getAttribute('d') ?? '';
// MobaXterm's own colouring rules, handed over by main with this tab's settings. The terminal reads them
// as data: Berth decides nothing about which words or which colours.
port.onSettings((s) => term.colourRules(typeof s?.rules === 'string' ? s.rules : ''));
// Where this tab's list was standing when Berth last closed, handed over with the tab's own settings. It is
// used for the first listing and nothing else: where he goes afterwards is his (his, 2026-11-22, on coming
// back to the box's starting folder in every tab and having to walk down again).
let cameBackIn = '';
// What this tab looks like, filled in once the splitter is set up. The file pane asks for it when he
// presses the line that makes this tab's look the default.
let layoutNow: () => { termZoom: number; filesShare: number } = () => ({ termZoom: 100, filesShare: 0.24 });
port.onSettings((s) => {
  if (typeof s?.folder === 'string' && s.folder !== '') cameBackIn = s.folder;
});

// The lab moves the moment the opening stages appear, so the probes can read them without a box that takes
// a second and a half to answer. It moves a threshold on a panel this page draws itself and reaches nothing
// else: main is told nothing by it and no box hears it.
window.berthSlowOpen = (ms) => {
  chrome.slowAfterMs = Math.max(0, Number(ms) || 0);
  draw();
};

window.berthBlocks = () => ({ hue, marks: blocks.marks.length, drawn: drawn.size, prompts: blocks.prompts, gaveUp: blocks.gaveUp, seenRow, held: term.held(), fault: blocksFault, shapeFault, doing: blocks.doing, typed: blocks.typed, shape: blocks.shape !== null });
// Where each mark is, as drawn and as now, with the line it stands on and the one above: for the probes'
// details only. On Windows the copies read a row with no command on it (2026-12-22) and the probe could not
// say which row it had read.
window.berthBlockRows = () => blocks.marks.map((m) => {
  const now = drawn.get(m.id)?.rowNow() ?? -2;
  return { id: m.id, row: m.row, now, width: m.width, line: now >= 0 ? term.lineAt(now) : '', above: now > 0 ? term.lineAt(now - 1) : '' };
});
window.berthTerm = { ...term, policyFaults: () => policyFaults.slice(0, 20), pace: () => ({ front, share, rested, taken: total, waiting: waiting.length }) };

// Output goes to the terminal one piece after another, and is counted as taken once the terminal has worked
// through it: the box sends on only then, so what waits here is never more than the fixed amount a box may be
// ahead (512 KiB).
//
// The tab in front works through output as fast as it can. So does a tab behind, shown or not, with one
// exception: when the PC is out of processor time, main tells the tabs behind a share, and a tab behind then
// rests after each piece for as long as keeps its work to that share. The tab in front never rests.
let total = 0;
let front = true;
let share = 1;
let rested = 0; // how often this tab rested, for the lab
const waiting: Uint8Array[] = [];
let feeding = false;
let ack = 0;
const taken = (n: number): void => {
  total += n;
  // Told to main a few times a frame at most, not once a piece: the count is cumulative, so nothing is lost.
  if (ack === 0) ack = window.setTimeout(() => { ack = 0; port.taken(total); }, 8);
};
const feed = (): void => {
  const bytes = waiting.shift();
  if (!bytes) {
    feeding = false;
    return;
  }
  feeding = true;
  const began = performance.now();
  term.write(bytes, () => {
    taken(bytes.byteLength);
    readShape();
    const rest = front || share >= 1 ? 0 : Math.min(250, (performance.now() - began) * (1 / share - 1));
    if (rest < 1) return feed();
    rested++;
    setTimeout(feed, rest);
  });
};
port.onOutput((bytes) => {
  waiting.push(bytes);
  if (!feeding) feed();
});
port.onPace((now) => { share = now; });

// Ctrl+Shift+A: the whole terminal, selected and copied. The press never reaches this page as a key: main
// answers it and says so here, so a box can neither see it nor make it happen.
port.onWhole(() => {
  const all = term.takeAll();
  if (all === '') {
    term.note('Berth: there is nothing in this terminal to copy');
    return;
  }
  port.copy(all.slice(0, COPY_MAX));
  term.note(`Berth: the whole terminal is copied, ${all.split('\n').length} lines`);
});

// Main saw a right press on this view and asks what it landed on. The page answers; it does not decide. A
// press with Shift held on the terminal asks for the menu, and the answer carries what a menu over it could
// offer so that no line is drawn for something the terminal does not have. Anything else is a paste, which
// is what a right press in a terminal has always done here, and so is saying nothing at all: main waits a
// moment and pastes. Main is told what the menu could offer, never where it goes: main saw the press.
port.onRightClick(() => {
  const press = term.rightPress();
  // Only a press this terminal itself saw, and saw just now, is answered for. A press anywhere else in the
  // page reaches main all the same, because main watches the whole view: on a grip, on either pane's head
  // or on the foot of the file list there is nothing under the pointer that a paste belongs to, and
  // answering 'paste' for one of those put the clipboard into the box from a press nowhere near it.
  const mine = press !== null && Date.now() - press.at < 1000;
  if (!mine) {
    port.rightClickWas('none', false, false, false);
    return;
  }
  port.rightClickWas(press.menu ? 'menu' : 'paste', term.hasSelection(), term.held() > 0, press.onBlock);
});

// One line of the block's own menu. What it hands over goes out on the same two guarded channels a press on
// the mark already uses, so a line of this menu can do nothing a press on the mark could not.
port.onBlockAsk((what) => {
  if (!term.blockPressed(what)) term.note('Berth: that command is no longer in this terminal');
});

// One line of that menu: what is selected, handed over for the clipboard. The same guarded channel a
// selection goes out on, so the tab in front of a window in use is the only one that can write a clipboard.
port.onCopyAsk(() => {
  const text = term.selection();
  if (text === '') {
    term.note('Berth: there is nothing selected to copy');
    return;
  }
  port.copy(text.slice(0, COPY_MAX));
});

// Clear: everything this terminal holds goes. Nothing is typed into the box, because nothing in Berth is
// ever typed into a shell by the app (plan B2.5): the terminal's own buffer is emptied and the box is not
// told, which is why the prompt he is standing on stays where it is.
port.onClear(() => {
  if (term.held() === 0) {
    term.note('Berth: there is nothing in this terminal to clear');
    return;
  }
  term.clear();
  // Everything this tab had drawn on the rows that have gone goes with them, and so does the reading's own
  // memory of where those rows were. Two separate things break otherwise. The library drops its own markers
  // when a terminal is cleared, so each decoration hanging off one is already dead while this map still
  // holds it, and a block already in here is never drawn a second time: the first command he typed after a
  // Clear would have no mark at all. And the rows the reading still holds marks for are rows that now hold
  // something else, so those marks are drawn again where they never belonged: three lines, two prompts and
  // four marks, one command after a Clear.
  for (const block of drawn.values()) {
    try {
      block.off();
    } catch {
      // It went with the rows it was drawn on. Nothing left to take off.
    }
  }
  drawn.clear();
  blocks.forgetMarks();
  seenRow = 0;
  readShape();
});

// Ctrl+Shift+S: the whole terminal into a file. The page hands over the text and nothing else; where the
// file goes is main's to ask and his to answer, because a page may never name a file (plan B2.7).
port.onSaveAsk(() => {
  const all = term.whole();
  if (all === '') {
    term.note('Berth: there is nothing in this terminal to save');
    return;
  }
  port.save(all.slice(0, SAVE_MAX), 'this terminal');
});

// Reading this box's prompt, and from it whether something is running in this tab. It is a reading aid: the
// lines come from the terminal's own buffer after the box's bytes have been drawn, and nothing any safety
// question depends on is decided from them (plan A5, B3). What it is for is the marks on a tab that is not in
// front, and the one notification when something long finishes.
const blocks = new Blocks();
let seenRow = 0;
let saidDoing = '';
let saidTyped = false; // what main was last told about something being at the prompt
// The blocks drawn so far, by the number of the prompt they belong to, and how to take each one off again.
// A prompt is drawn once: one redrawn as he types is the same block, not another one. The number is the
// mark's own and never a row, because rows move under everything once the terminal is full and starts
// forgetting its oldest lines.
const drawn = new Map<number, { off(): void; rowNow(): number }>();
let hue = '';
let blocksFault = ''; // what stopped a block being drawn, if anything: the lab reads it
let copied = ''; // what the last press on a block's copy did, for the lab
const drawBlocks = (): void => {
  if (hue === '') return; // no box, no colour of its own: nothing to draw a block in
  try {
    drawBlocksNow();
  } catch (err) {
    // Drawing a block is a reading aid. It runs inside the path that takes a box's output, and a reading
    // aid must never be the thing that stops a terminal from drawing what the box said.
    blocksFault = err instanceof Error ? err.message : String(err);
    document.documentElement.dataset['blocks'] = blocksFault;
  }
};
const drawBlocksNow = (): void => {
  for (const m of blocks.marks) {
    if (drawn.has(m.id)) continue;
    // What this block printed is read when the press happens, not now: the command may still be running,
    // and the rows under it are the box's to fill until its prompt comes back.
    const block = term.blockAt(m.row, m.width, hue, (what) => {
      // Where this block and the next one are now, not where they were when they were drawn: once the
      // scrollback is full the oldest lines go and every row below them means a different line, so the
      // numbers they were made with would have copied somebody else's output.
      const from = drawn.get(m.id)?.rowNow() ?? m.row;
      const next = blocks.marks.find((x) => x.id > m.id);
      const until = next ? (drawn.get(next.id)?.rowNow() ?? next.row) : term.rows();
      const output = from < 0 || (until >= 0 && until <= from) ? '' : term.outputAfter(from, until < 0 ? term.rows() : until);
      // The command is what stands on the prompt's own row after the prompt itself, and the prompt's width
      // is what the reading already measured. It is read at the press, like the output, because the row may
      // have moved since the block was drawn.
      const command = from < 0 ? '' : term.lineAt(from).slice(m.width).trim();
      const wanted = what === 'command' ? command
        : what === 'command-and-output' ? (command === '' ? output : output === '' ? command : `${command}\n${output}`)
        : output;
      const toFile = what === 'output-to-file';
      // A press that did nothing says so, in Berth's own line: a button that looks as if it worked when it
      // did nothing is the silence this app is built not to have.
      const nothing = what === 'command' ? 'that line has no command on it'
        : what === 'command-and-output' ? 'there is nothing on that block to copy'
        : 'that command printed nothing';
      if (wanted === '') term.note(`Berth: ${nothing}, so nothing was ${toFile ? 'saved' : 'copied'}`);
      else if (toFile) port.save(wanted.slice(0, SAVE_MAX), 'what one command printed');
      else port.copy(wanted.slice(0, COPY_MAX));
      copied = wanted === '' ? 'nothing' : toFile ? 'saving' : 'copied';
      document.documentElement.dataset['copied'] = copied;
    });
    if (block) drawn.set(m.id, block);
  }
  // What the reading no longer holds is taken off, oldest first: a decoration is a thing on a screen, and
  // the ones belonging to commands long scrolled away are not worth keeping.
  const oldest = blocks.marks[0]?.id ?? 0;
  for (const [id, block] of [...drawn]) {
    if (id >= oldest) continue;
    block.off();
    drawn.delete(id);
  }
};

// The whole of the reading, guarded. Only the drawing was: the reading of the buffer, the prompt matching
// and the word to main were not, and all three run inside the path that takes a box's output. A reading aid
// may never be the thing that stops a terminal from drawing what a box said (plan A5, B3), and "I found
// nothing in them that throws today" is not the same as a guard.
const readShape = (): void => {
  try {
    readShapeNow();
  } catch (err) {
    shapeFault = err instanceof Error ? err.message : String(err);
    document.documentElement.dataset['shape'] = shapeFault;
  }
};
let shapeFault = '';
// A command finished: the folder on screen is listed again from the box. A build, an rm, a tar or anything
// else he just ran changes what is in the folder he is looking at, and a list that still shows what was
// there before the command is a list he would act on. It is the folder he is already in and nothing about
// where he stands changes, which is the one half of this that is not a guess: what folder the shell itself
// is in is never read out of a prompt, because a prompt can print a relative path, a tmux title, or a path
// on another host after an inner ssh, and a pane that jumps to the wrong folder is worse than one that does
// not jump (his, 2026-11-20).
//
// It is a hook set once the pane exists and not a call straight to it: the reading of the box's output can
// run before the pane is built, and naming the pane's own const from up here throws where it stands in its
// own dead zone, which no type check can see and which kills this page outright.
let afterCommand: (() => void) | null = null;
let promptsSeen = 0;
// The box's welcome text (F3, his, 2026-12-22): what a box prints at every sign-in before its first prompt,
// Ubuntu's documentation lines, its update counts, its last login. At the first prompt of each session it is
// moved up into the scrollback, so the tab opens with the prompt at the top. Nothing is sent to the box and
// nothing is lost: it is all there scrolling up. Rows lifted, for the probes.
let welcomeFirst = true;
let welcomeLifted = 0;

const readShapeNow = (): void => {
  const got = term.since(seenRow);
  seenRow = got.next;
  for (const [i, l] of got.lines.entries()) blocks.sawLine(l.text, l.atCursor, got.next - (got.lines.length - 1 - i));
  drawBlocks();
  const done = blocks.takeFinished();
  // Main is told only when it changes, and the finished command's length is a number and nothing else: what
  // was typed is his own text and never leaves this view (plan B2.7).
  // A prompt, and not a command seen to have taken a while, is what tells the pane its folder may have
  // changed. A command only counts as finished once it was seen running, which is right for the mark on a
  // tab and for the one notification he asked for: he does not want a mark for every ls. But `rm`, `mv` and
  // `touch` are instant and never pass through running at all, and those are exactly the commands that
  // change what is in the folder he is looking at. A new prompt means the one before it is over, however
  // long it took.
  if (blocks.prompts > promptsSeen) {
    promptsSeen = blocks.prompts;
    if (welcomeFirst) {
      welcomeFirst = false;
      welcomeLifted = term.lift();
      document.documentElement.dataset['welcomeLifted'] = String(welcomeLifted);
    }
    afterCommand?.();
  }
  // Whether there is something at the prompt goes with it, and it is said whenever it changes as well as
  // whenever the doing does: main has to know it at the moment of a paste, not a moment later.
  if (done) port.doing(blocks.doing, done.ms, blocks.typed);
  else if (blocks.doing !== saidDoing || blocks.typed !== saidTyped) port.doing(blocks.doing, 0, blocks.typed);
  saidTyped = blocks.typed;
  // And the terminal itself says it: while something runs, the cursor is Berth's own moving mark rather
  // than a block sitting still (his, 2026-11-22).
  term.working(blocks.doing === 'running');
  saidDoing = blocks.doing;
};

// The box's sign-in text, before anything else it prints. It is words, not a program's output: nothing in it
// is obeyed or answered. It is folded into one line at the top, and written into the terminal when that line
// is opened, so nothing a box said is lost and nothing it said is drawn before it is asked for.
const decoder = new TextDecoder();
let signInText = '';
port.onBanner((bytes) => {
  signInText += decoder.decode(bytes, { stream: true });
  chrome.signIn = folded(signInText);
  draw();
});

const words = (info: TabInfo): string => {
  const l = info.link;
  if (!info.box) return info.cause ? `${info.state}: ${info.cause}` : info.state;
  if (info.state === 'not-answering') return 'this tab\'s engine is not answering';
  switch (l.phase) {
    case 'up':
      return l.silentSinceMs > 0 ? 'no answer: the link is kept' : l.waitingOnWindow ? 'connected: the box is waiting on this window' : 'connected';
    case 'ended':
      return `ended: ${l.cause.replace(/-/g, ' ')}${l.endedIn && l.endedIn !== 'up' ? ` (while ${l.endedIn.replace(/-/g, ' ')})` : ''}`;
    case 'none':
      return info.state === 'gone' ? `gone: ${info.cause}` : 'starting';
    default:
      return l.phase.replace(/-/g, ' ');
  }
};
// What the view draws around the terminal (chrome.tsx), and when each phase was first seen here, so the times
// in the opening stages are ones this window can vouch for.
const chrome: Chrome = {
  info: null,
  since: {},
  endedAt: 0,
  againIn: 0,
  signIn: null,
  signInOpen: false,
  onReconnect: () => port.reopen(true),
  onCancel: () => port.reopen(false),
  onOpenSignIn: (open) => {
    chrome.signInOpen = open;
    if (open && signInText !== '') term.words(`${signInText.replace(/\n*$/, '')}\n`);
    draw();
  },
};
const draw = (): void => drawChrome(chromeAt, signInAt, linkAt, chrome);

let last = '';
// The tab's file browser, on its own channel to the box. It is asked for a folder once the link is up: before
// that there is nothing to ask.
const asker = makeAsker(port);
const viewer = startViewer(document.body, port, asker);
const files = startFiles(document.getElementById('files') as HTMLDivElement, port, asker, (p, n, b) => viewer.open(p, n, b), () => layoutNow());
afterCommand = () => files.again(true);
let askedFor = '';

port.onState((info) => {
  // The terminal is framed in its box's colour, so which box you are typing into is visible without reading a
  // tab label: the tabs already carry that colour and the terminal did not, which the design always said it
  // should (the owner, 2026-11-17). The frame goes quiet when the session is not up, so a dead tab does not wear
  // the same colour as a live one.
  const live = info.box !== null && ['connecting', 'key-exchange', 'signing-in', 'up'].includes(info.link.phase);
  document.documentElement.style.setProperty('--hue', info.box ? `var(--box-${info.box.colour})` : 'var(--line)');
  // The same colour, read back as the six digits a terminal decoration needs: the stylesheet is where a
  // box's colours are written down, once, and this reads them from it rather than holding a second copy.
  if (info.box) {
    const read = getComputedStyle(document.documentElement).getPropertyValue(`--box-${info.box.colour}`).trim();
    if (/^#[0-9a-fA-F]{6}$/.test(read)) hue = read;
  }
  document.documentElement.dataset['live'] = live ? 'yes' : 'no';
  const now = words(info);
  state.textContent = now;
  state.dataset['phase'] = info.box ? info.link.phase : info.state;
  if (info.box) state.dataset['box'] = '';
  else delete state.dataset['box'];
  if (now === 'connected') delete state.dataset['held'];
  else state.dataset['held'] = '';
  if (chrome.since[info.link.phase] === undefined) chrome.since[info.link.phase] = performance.now();
  if (info.link.phase === 'ended' && chrome.endedAt === 0) chrome.endedAt = Date.now();
  chrome.againIn = info.againAt;
  chrome.info = info;
  draw();
  // The folders pinned on this box. Main hands them with the box, so a pin made in one tab shows in every
  // other tab on the same box without either of them asking.
  files.pinnedAre(info.box?.pinned ?? []);
  files.boxHasBeen(info.box?.been ?? []);
  // The file browser opens on the tab's own place once the link is up, and only once: moving about afterwards
  // is the person's, not the window's. A tab with no place of its own starts where the account's home is,
  // which the box works out itself from ".".
  if (live && info.link.phase === 'up' && askedFor === '') {
    // The tab's own folder: the place's, or the box's starting folder, or the account's home, which the box
    // works out itself from ".". The shell started there too, so the two begin together.
    askedFor = cameBackIn !== '' ? cameBackIn : info.box?.folder ? info.box.folder : '.';
    files.open(askedFor);
    // What has been in this disk's trash longer than the box keeps things goes now, once per tab, as the plan
    // says (B2.5, entry 4). It is the one thing Berth does on a box without being asked, it touches nothing
    // but its own trash, and what it took is said on the pane rather than done in silence.
    files.emptyOldTrash();
  }
  // The end of a link is also written where it happened, in the terminal, in Berth's own words.
  if (info.box && info.link.phase === 'ended' && now !== last) term.note(`Berth: the link is gone: ${ending(info.link.cause).said} at ${clock(Date.now())}`);
  // A keeps-running place whose shell ended at once with the status a shell gives a command it could not
  // find: the box has no tmux. Said as that, once, because "the shell ended" tells him nothing he can act on.
  if (info.box?.keepsRunning && info.link.phase === 'ended' && info.link.exitStatus === 127 && now !== last) {
    term.note(`Berth: this box has no tmux, so ${info.box.place} cannot keep running. Take the tick off the place, or install tmux on the box.`);
  }
  if (info.link.droppedBytes > 0 && now !== last) term.note(`Berth: ${info.link.droppedBytes} typed bytes could not be kept for the box`);
  last = now;
});

// A new session on the same box: said in the terminal, where the old one's output still stands, and the
// stages start again from nothing.
port.onAgain(() => {
  term.note(`Berth: a new session on ${chrome.info?.box?.name ?? 'the box'}${chrome.info?.box?.place ? `, ${chrome.info.box.place}` : ''}`);
  chrome.since = {};
  chrome.endedAt = 0;
  chrome.signIn = null;
  chrome.signInOpen = false;
  signInText = '';
  told = '';
  // A new session prints its welcome again, and it is moved up as the first was.
  welcomeFirst = true;
  draw();
});

// A paste, from main, which read the clipboard for a key or a click it saw itself. It goes to the box the way
// a paste should: inside the markers if the box asked to be told where a paste begins and ends, as it is if
// not. Nothing of it is drawn here first: the box's own shell echoes it, as it does for anything typed.
port.onPaste((text) => {
  const bytes = new TextEncoder().encode(forBox(text, term.bracketedPaste()));
  for (let at = 0; at < bytes.byteLength; at += 32 * 1024) port.send(bytes.subarray(at, at + 32 * 1024));
});
// Whether the box has asked to be told where a paste begins: main needs it to say so before sending one.
let saidMode = false;
setInterval(() => {
  const now = term.bracketedPaste();
  if (now === saidMode) return;
  saidMode = now;
  port.pasteMode(now);
}, 250);

// While a bar is showing, R alone asks for a new session: the key cannot reach the box (the link is gone), or
// is being kept for a link that may never come back. Both bars say so on their button. Every other key, and R
// with any other key held, goes to the terminal as always.
window.addEventListener('keydown', (e) => {
  const bar = chrome.info && chrome.info.box && (chrome.info.link.phase === 'ended' || (chrome.info.link.phase === 'up' && chrome.info.link.silentSinceMs > 0));
  if (!bar || e.key !== 'r' && e.key !== 'R') return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  port.reopen(true);
}, true);

// The grip between the two panes. How much room the files take is this tab's own, as its list size is, and it
// is held to a share of the window rather than a number of pixels, so a window made narrow cannot leave the
// terminal a sliver nothing can be read in. It answers the keyboard as well as the hand: a thing that can
// only be dragged is a thing nobody with a keyboard can move at all (BUILD-RULES 2.16).
{
  const grip = document.getElementById('grip') as HTMLDivElement;
  const split = document.getElementById('split') as HTMLDivElement;
  const LEAST = FILES_LEAST; // of the window across
  const MOST = FILES_MOST;
  let share = 0;
  // Where a tab starts: the width made the default with "Use this layout for every tab", or none, which is
  // the stylesheet's own. The way back goes here, not to the stylesheet, or a tab put back would sit at a
  // width no other tab has.
  let startsAt = 0;
  const put = (to: number): void => {
    share = Math.min(MOST, Math.max(LEAST, to));
    split.style.setProperty('--files-w', `${(share * 100).toFixed(2)}%`);
    grip.setAttribute('aria-valuenow', String(Math.round(share * 100)));
  };
  const shareNow = (): number => {
    const whole = split.getBoundingClientRect().width;
    const files = document.getElementById('files-pane')!.getBoundingClientRect().width;
    return whole > 0 ? files / whole : 0.24;
  };
  // Where on the grip it was taken. The edge moves by as far as the hand moves, never to where the hand is:
  // it was put at the pointer, so taking the grip by its far side moved the pane by the grip's own width at
  // the first twitch (his video, 2026-12-22: nine pixels, without a drag).
  let grabbedAt = 0;
  grip.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    try { grip.setPointerCapture(e.pointerId); } catch { /* a pointer the window no longer has: the move still follows it */ }
    grip.dataset['held'] = 'yes';
    grabbedAt = e.clientX - document.getElementById('files-pane')!.getBoundingClientRect().right;
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e: PointerEvent) => {
    if (!grip.dataset['held']) return;
    const box = split.getBoundingClientRect();
    if (box.width > 0) put((e.clientX - grabbedAt - box.left) / box.width);
  });
  const letGo = (e: PointerEvent): void => {
    if (!grip.dataset['held']) return;
    delete grip.dataset['held'];
    try { grip.releasePointerCapture(e.pointerId); } catch { /* it was already let go */ }
  };
  grip.addEventListener('pointerup', letGo);
  grip.addEventListener('pointercancel', letGo);
  // Back where a tab starts, which is the way out of any corner it has been dragged into. Both ways out go
  // through here: taking the property off and leaving the share the grip was holding meant the next arrow key
  // stepped from the corner it had just left and landed straight back in it.
  // Where a tab starts when no width has been made the default: as wide as its columns need, within the
  // grip's own two ends (his, 2026-12-22). It was clamp(260px, 30%, 420px), a width with no relation to the
  // columns, and on his screen the heads alone were thirty pixels wider than it: every folder, an empty one
  // included, scrolled sideways and Modified was cut. Only a pane nobody has set follows it; a width he
  // dragged, or made every tab's, is his.
  let need = 0;
  const fitColumns = (): void => {
    if (share !== 0 || startsAt !== 0 || need <= 0) return;
    const whole = split.getBoundingClientRect().width;
    if (whole <= 0) return;
    const px = Math.min(MOST * whole, Math.max(LEAST * whole, need));
    split.style.setProperty('--files-w', `${Math.round(px)}px`);
    // Every width the pane is fitted to, as it happens: a width held for one frame is invisible to anything
    // that reads the pane later, and that is how the 379/451 swing on every folder hid (2026-12-22).
    split.dataset['fits'] = `${split.dataset['fits'] ?? ''} ${Math.round(px)}`.slice(-200);
  };
  files.onNeed((px) => {
    need = px;
    fitColumns();
  });
  new ResizeObserver(fitColumns).observe(split);
  const putBack = (): void => {
    if (startsAt > 0) {
      put(startsAt);
      share = 0;
    } else {
      split.style.removeProperty('--files-w');
      share = 0;
      fitColumns();
    }
    grip.setAttribute('aria-valuenow', String(Math.round(shareNow() * 100)));
  };
  grip.addEventListener('dblclick', putBack);
  // The layout he made the default: where the splitter sits, and the terminal's zoom. A tab that opens
  // after he has set it opens looking like the one he set it from (his, 2026-11-23: he pointed at a window
  // and said make it the default). The pane's own size travels on the same message and is the file pane's
  // to apply, as it always was.
  port.onSettings((s) => {
    if (typeof s?.termZoom === 'number' && s.termZoom >= 50 && s.termZoom <= 300) {
      term.zoomSet(s.termZoom);
      showZoom(term.zoomAt(), '');
    }
    if (typeof s?.filesShare === 'number' && s.filesShare >= LEAST && s.filesShare <= MOST) {
      startsAt = s.filesShare;
      put(s.filesShare);
    } else if (s?.filesShare === 0 && startsAt !== 0) {
      startsAt = 0;
      putBack();
    }
  });
  // What this tab looks like now, for the line that makes it the default: the splitter too, as a share of the
  // window, so a tab in a window of another width still gives the panes the same proportion.
  layoutNow = () => ({ termZoom: term.zoomAt(), filesShare: Math.min(MOST, Math.max(LEAST, share || shareNow())) });
  grip.addEventListener('keydown', (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === 'ArrowLeft') put((share || shareNow()) - step);
    else if (e.key === 'ArrowRight') put((share || shareNow()) + step);
    else if (e.key === 'Home') put(LEAST);
    else if (e.key === 'End') put(MOST);
    else if (e.key === 'Enter' || e.key === ' ') putBack();
    else return;
    e.preventDefault();
  });
  grip.setAttribute('aria-valuemin', String(Math.round(LEAST * 100)));
  grip.setAttribute('aria-valuemax', String(Math.round(MOST * 100)));
  // Where it stands at rest, said once the panes have a width: a separator that announces nothing until it is
  // first moved tells a screen reader nothing about the window it is sitting in.
  requestAnimationFrame(() => grip.setAttribute('aria-valuenow', String(Math.round(shareNow() * 100))));
}

// The terminal is as large as the view, in whole cells, and the box is told its size.
// It is told once the typeface is there (a cell has no true size before), and after that only when it changes.
let told = '';
let ready = false;
const refit = (): void => {
  if (!ready) return;
  term.fit();
  const { cols, rows } = term.size();
  if (told === `${cols}x${rows}`) return;
  told = `${cols}x${rows}`;
  port.resize(cols, rows);
};
// The terminal's own size, by the same keys and the same wheel the file list beside it answers (his 13: "no
// zoom in/out in terminal at all"). They are taken on the terminal's own host, so a press meant for one pane
// never moves the other, and before the library sees them: Ctrl and a minus is a character a box would be
// sent, and the browser's own zoom would take the whole view, list and all.
const zoomSaid = document.getElementById('term-zoom') as HTMLSpanElement;
const showZoom = (at: number, end: string): void => {
  zoomSaid.hidden = at === 100 && end === '';
  zoomSaid.textContent = end === 'small' ? 'as small as it goes' : end === 'large' ? 'as large as it goes' : `${at}%`;
  if (at === 100 && end === 'own') { zoomSaid.hidden = false; zoomSaid.textContent = 'its own size'; }
};
// ---- Finding words in the terminal ----
//
// What a week of real use meets first and the gap this list named last: in his reference client he searches
// the scrollback every day. It reads the terminal's own buffer and nothing else, so not one byte goes to the
// box: the search is Berth looking at what it already holds (plan B2.5). The field opens on the glyph in the
// pane's head or on Ctrl+Shift+F, which is main's press and never this page's.
const findBar = document.getElementById('term-find') as HTMLDivElement;
const findField = document.getElementById('term-find-field') as HTMLInputElement;
const findCount = document.getElementById('term-find-count') as HTMLSpanElement;
const findOpenBtn = document.getElementById('term-find-open') as HTMLButtonElement;
const findBackBtn = document.getElementById('term-find-back') as HTMLButtonElement;
const findNextBtn = document.getElementById('term-find-next') as HTMLButtonElement;
findField.placeholder = 'Find in the terminal';
findField.setAttribute('aria-label', 'Find these words in what the box has printed');
findOpenBtn.title = 'Find in the terminal (Ctrl+Shift+F)';
// The one control that opens it and closes it, in the same place both times, wearing which it is. The field
// used to carry an X of its own and the bar covered this glyph, so the thing that opened the find could not
// close it: one control, uncovered, is both simpler and reachable.
findOpenBtn.setAttribute('aria-label', 'Find in the terminal');
findOpenBtn.append(glyph('search'));
findBackBtn.title = 'The one before this';
findBackBtn.setAttribute('aria-label', 'The match before this one');
findBackBtn.append(glyph('up'));
findNextBtn.title = 'The next one';
findNextBtn.setAttribute('aria-label', 'The next match');
findNextBtn.append(glyph('down'));
let finding = false;
// The count is what a highlight cannot say: how many there are and which one he is standing on. Nothing
// typed says nothing at all, rather than nought of nought, which reads as "it is not there".
const sayFound = (r: { found: boolean; at: number; of: number }): void => {
  const nothing = findField.value !== '' && r.of === 0;
  findCount.dataset['none'] = nothing ? 'yes' : 'no';
  findCount.textContent = findField.value === '' ? '' : r.of === 0 ? 'not found' : `${r.at + 1} of ${r.of}`;
  findBackBtn.disabled = r.of === 0;
  findNextBtn.disabled = r.of === 0;
};
const findStep = (way: 'next' | 'back'): void => sayFound(term.find(findField.value, way));
const shutFind = (): void => {
  if (!finding) return;
  finding = false;
  findBar.hidden = true;
  findOpenBtn.setAttribute('aria-expanded', 'false');
  // It clears itself as it closes: marks left on the screen behind a closed field are a terminal wearing
  // Berth's own colour over the box's output for no reason he can see.
  findField.value = '';
  term.findOff();
  sayFound({ found: false, at: -1, of: 0 });
  term.focus();
};
const openFind = (): void => {
  if (finding) { findField.select(); findField.focus(); return; }
  finding = true;
  findBar.hidden = false;
  findOpenBtn.setAttribute('aria-expanded', 'true');
  sayFound({ found: false, at: -1, of: 0 });
  findField.focus();
};
findOpenBtn.addEventListener('click', () => (finding ? shutFind() : openFind()));
findBackBtn.addEventListener('click', () => findStep('back'));
findNextBtn.addEventListener('click', () => findStep('next'));
// Typing looks as he types, forwards from where he is, which is what every find field he has ever used does.
findField.addEventListener('input', () => findStep('next'));
findField.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); shutFind(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.stopPropagation();
  findStep(e.shiftKey ? 'back' : 'next');
});
// Ctrl+Shift+F. Main saw the press and says so here; it never arrived as a key in this page.
port.onFind(() => openFind());

const zoomBy = (to: 'in' | 'out' | 'own'): void => {
  const r = term.zoom(to);
  showZoom(r.at, r.end);
  // A cell has a new size, so the box is told the new one: a box drawing to the old size draws over itself.
  refit();
};
host.addEventListener(
  'keydown',
  (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    const bigger = e.key === '+' || e.key === '=';
    const smaller = e.key === '-' || e.key === '_';
    const same = e.key === '0';
    if (!bigger && !smaller && !same) return;
    e.preventDefault();
    e.stopPropagation();
    zoomBy(same ? 'own' : bigger ? 'in' : 'out');
  },
  true,
);
host.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 'in' : 'out');
  },
  { passive: false, capture: true },
);
new ResizeObserver(refit).observe(host);
void term.ready.then(() => {
  ready = true;
  refit();
  term.focus();
});

// ---- The one line the window has to say, drawn over this tab's terminal ----
//
// It lives here and not on the window's own surface, because that surface lies UNDER the tab views
// whenever no dialog is open. Drawn there, it was painted behind his terminal: he copied thirty-six lines,
// the footer said "Copied 36 lines", and nothing appeared over it (his, 2026-11-27: "I dont see shit").
// The lab's pictures had composited the surface on top regardless of the real order, so the picture he was
// shown was not a picture of his window.
//
// Over the middle of the terminal because it is a child of the terminal's own pane: nothing has to be told
// where the splitter is. A refusal stays twice as long as something that worked, because a refusal is the
// one he has to act on. Neither can be pressed, because there is nothing to press.
const said = document.createElement('div');
said.className = 'toast toast-in-tab';
said.id = 'said';
said.setAttribute('role', 'status');
said.setAttribute('aria-live', 'polite');
said.hidden = true;
const saidGlyph = document.createElement('span');
const saidWords = document.createElement('span');
saidWords.className = 'toast-said';
said.append(saidGlyph, saidWords);
document.getElementById('term-pane')?.append(said);
let saidAt = 0;
let saidFade = 0;
let saidGone = 0;
// A short low note when a copy was refused, and never when one worked (his, 2026-11-27: "a red sound error
// when not copied, small, not annoying"). It is made here rather than played from a file: a file is a thing
// to ship, to pick a format for and to get wrong on one machine, and two notes of a sine wave are neither.
// The context is made the first time a sound is wanted, in a task of its own once whatever asked for it has
// returned. It used to be made on the first press or key in the tab, because Chromium will not let a page
// sound before it has been touched; building it there cost that key 40 to 80 ms in every tab (found
// 2026-12-22 by the speed probe, against its numbers from before F1), for a sound most tabs never make.
// Chromium still wants the page touched first, and it is: a copy follows a press or a key in this tab, and
// Chromium remembers that touch for the life of the page. `undefined` is not made yet, `null` could not be
// made, and the notes asked for while it is being made wait for it.
let sound: AudioContext | null | undefined;
let soundWaiting: Array<(typeof NOTES)[keyof typeof NOTES]> | null = null;
// What each of the two sounds is. Both are short and neither is a klaxon: loud here is his word for
// unmissable, not for large (F1, 2026-12-06: "make it loud the error of copy ... and make a sound for
// successful copy both loud"). They are told apart by their shape before their level: a copy that worked
// goes up in two notes, a copy that did not goes down in three, which is what an ear reads as wrong
// without being told. Triangle rather than sine: it carries across a room at the same level, so it can be
// heard without being turned up.
//
// Made here rather than played from a file: a file is a thing to ship, to pick a format for and to get
// wrong on one machine, and a few notes are neither.
const NOTES = {
  good: { hz: [587, 880], each: 0.055, gap: 0.055, level: 0.10 },
  bad: { hz: [330, 247, 165], each: 0.075, gap: 0.085, level: 0.18 },
} as const;
let rang = 0;
const play = (n: (typeof NOTES)[keyof typeof NOTES]): void => {
  if (!sound || sound.state === 'closed') return;
  if (sound.state === 'suspended') void sound.resume();
  const now = sound.currentTime;
  for (const [i, hz] of n.hz.entries()) {
    const note = sound.createOscillator();
    const level = sound.createGain();
    note.type = 'triangle';
    note.frequency.value = hz;
    const at = now + i * n.gap;
    level.gain.setValueAtTime(0.0001, at);
    level.gain.exponentialRampToValueAtTime(n.level, at + 0.012);
    level.gain.exponentialRampToValueAtTime(0.0001, at + n.each);
    note.connect(level).connect(sound.destination);
    note.start(at);
    note.stop(at + n.gap);
  }
};
const say = (bad: boolean): void => {
  const n = bad ? NOTES.bad : NOTES.good;
  if (sound !== undefined) play(n);
  else if (soundWaiting) soundWaiting.push(n);
  else {
    soundWaiting = [n];
    setTimeout(() => {
      try {
        sound = new AudioContext();
      } catch {
        sound = null;
      }
      // Written down for the probes: whether this tab has one, and whether it is awake.
      document.documentElement.dataset['sound'] = sound ? sound.state : 'none';
      const notes = soundWaiting ?? [];
      soundWaiting = null;
      for (const each of notes) play(each);
    }, 0);
  }
  // What the notice did, written on the notice. The window cannot hear itself, so without this a sound
  // that stopped being made would look exactly like one that was.
  rang += 1;
  said.dataset['rang'] = bad ? 'bad' : 'good';
  said.dataset['rangCount'] = String(rang);
};
port.onSaid((now) => {
  if (now.text === '' || now.at === 0 || now.at === saidAt) return;
  saidAt = now.at;
  showSaid(now.text, now.bad, true);
});
// `ring` is false for a notice that is not about a copy: the two sounds mean "copied" and "not copied", and
// ringing the first for anything else would teach his ear that it means nothing.
function showSaid(text: string, bad: boolean, ring: boolean): void {
  clearTimeout(saidFade);
  clearTimeout(saidGone);
  // The pane's own two: 'checked' for something that happened and 'close' for something that did not.
  // The window's surface calls the first one 'ok'; this page has no such shape, and asking for one it
  // does not have draws a question mark, which the glyph sweep caught on the first run.
  saidGlyph.replaceChildren(glyph(bad ? 'close' : 'checked'));
  saidWords.textContent = text;
  said.classList.toggle('toast-bad', bad);
  said.classList.remove('toast-going');
  // The attention pulse is a fresh one every time, so two refusals in a row are two pulses and not one
  // that is already half over. Removing the class and reading the element back is what restarts it.
  said.classList.remove('toast-loud');
  said.hidden = false;
  if (bad) {
    void said.offsetWidth;
    said.classList.add('toast-loud');
  }
  if (ring) say(bad);
  const stays = bad ? 5000 : 2400;
  saidFade = window.setTimeout(() => said.classList.add('toast-going'), stays);
  saidGone = window.setTimeout(() => { said.hidden = true; said.classList.remove('toast-going'); }, stays + 320);
}

// F10, his, 2026-12-22: he selects text, goes to another window, comes back, and the old selection is still
// lit. Coming back clears it and says so where "Copied" shows. Nothing is lost: what he selected was copied
// when he selected it. Main sends this only when the window itself comes back, never on a switch between
// Berth's own tabs.
port.onUnselect(() => {
  if (term.unselect()) showSaid('Selection cleared', false, false);
});

watchView(port);
port.onShown((now) => {
  front = now;
  if (!front) return;
  refit();
  term.focus();
  painted(port);
});
