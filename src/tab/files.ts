// The tab's own file browser: the box's files, beside its terminal, on the file channel of its own.
//
// Nothing here waits on the network. A listing arrives a page at a time and each page is drawn as it comes, so
// the first rows of a folder with thousands of files are on screen while the rest are still being read. Moving
// to another folder abandons the listing that was running, and its late pages are dropped by their number
// rather than drawn over the new one.
import { BY_END, BY_NAME } from './filetypes';
import { whenAs, whenShort } from '../common/when';
import { openMenu, shutMenu, type MenuLine } from '../ui/menu';
import { foldSteps } from './path-steps';
import { GRAB_MAX, MOST_AT_ONCE, type FileAsk, type FilePage, type FileRow, type TabPort } from '../common/ipc';

// What the window says for each way a listing can stop. A box's own words are never shown: it chooses them.
const WHY: Record<string, string> = {
  'no-such-file': 'That folder is not there',
  denied: 'This account may not read that folder',
  'too-many': 'More files than Berth will read from one folder',
  unsupported: 'This box has no file subsystem',
  'no-answer': 'The box did not answer',
  'no-link': 'There is no link to the box',
  failed: 'That folder could not be read',
};

// What the window says for each way a download can end. As with a listing, a box's own words are never shown.
const DOWNLOAD_WHY: Record<string, string> = {
  'not-a-name': 'Name not allowed on this PC',
  'already-there': 'Already here: same name',
  'not-the-same': 'Not kept: it did not match',
  'pc-denied': 'Download folder not writable',
  'pc-full': 'Not enough room on this disk',
  'no-such-file': 'That file is not there any more',
  // A folder. It is refused whole rather than brought over in part: half a folder that says it is a folder
  // is worse than a refusal he can read.
  'folder-too-deep': 'Not downloaded: too deep',
  'folder-too-many': 'Not downloaded: over 5,000 files',
  'folder-part': 'Partly downloaded: some unreadable',
  denied: 'This account may not read that file',
  unsupported: 'This box has no file subsystem',
  'no-answer': 'The box did not answer',
  'no-link': 'There is no link to the box',
  stopped: 'It was stopped before it began',
  'link-gone': 'Stopped: the link went',
  'bigger-than-said': 'Stopped: bigger than the box said',
  failed: 'It could not be downloaded',
};

// And for a file sent the other way. The same reasons where they are the same, and its own where they are not.
const SEND_WHY: Record<string, string> = {
  'not-a-name': 'Name not allowed on the box',
  'not-a-folder': 'Not a folder on the box',
  'in-the-way': 'Not sent: something is in the way',
  'already-there': 'Already on the box: same name',
  'box-full': 'Not enough room on the box',
  'not-the-same': 'Not put in place: no match',
  denied: 'This account may not write there',
  unsupported: 'This box has no file subsystem',
  'no-answer': 'The box did not answer',
  'no-link': 'There is no link to the box',
  'not-now': 'Not sent: another question is open',
  'nothing-chosen': 'No file was chosen',
  // His own Keep. Never empty: a transfer with no ending is one still running (F2, 2026-12-22, caught by
  // the probes when it was briefly empty and the strip held the upload for good). Not said on the foot.
  kept: 'Left as it was',
  stopped: 'It was stopped before it began',
  'link-gone': 'Stopped: the link went',
  failed: 'It could not be sent',
};

// What a mark on a finished transfer means, in words. The two ways round are not the same sentence: one says
// what this PC now holds, the other what the box now holds.
const MARK: Record<string, string> = {
  checked: 'checked against the box',
  changed: 'it changed on the box while it was read, so it could not be checked',
  'not-checked': 'the box could not check it',
  '': 'it was not checked',
};

const SENT_MARK: Record<string, string> = {
  checked: 'and the box holds the same file',
  changed: 'but it changed on this PC while it was read, so it could not be checked',
  'not-checked': 'but the box could not check it',
  '': 'but it was not checked',
};

// What the window says for each way a delete, a restore or an emptying can end.
// How long a box's trash keeps things, which is the engine's own number said here so the button can name it.
const TRASH_DAYS = 7;

const TRASH_WHY: Record<string, string> = {
  refused: 'Not deleted: a protected path',
  'no-trash': 'This disk cannot hold a trash',
  // Asked for a delete that cannot be undone on a disk that could have kept the file. The engine looks for
  // a trash itself and will not be told otherwise, so this is a window that asked the wrong question.
  'trash-is-possible': 'Not deleted: this disk has a trash',
  'already-there': 'Not put back: the name is taken',
  'no-such-file': 'That is not there any more',
  denied: 'This account may not do that',
  unsupported: 'This box has no file subsystem',
  'no-answer': 'The box did not answer',
  'no-link': 'There is no link to the box',
  failed: 'It could not be done',
};

// What the window says for each way a new name, or a new folder, can end.
const NAME_WHY: Record<string, string> = {
  'already-there': 'Something here is already called that',
  'not-a-name': 'Name not allowed on a box',
  'no-such-file': 'That is not there any more',
  denied: 'This account may not do that here',
  unsupported: 'This box has no file subsystem',
  'no-answer': 'The box did not answer',
  'no-link': 'There is no link to the box',
  failed: 'The box would not do it',
};

// Every ask on the tab's one file channel takes a number from here, so the browser and the viewer can both
// use it and each knows which pages are its own.
export interface Asker {
  ask(a: Omit<FileAsk, 'id'> & { id?: number }): number;
}

export function makeAsker(port: TabPort): Asker {
  let next = 1;
  return {
    ask(a) {
      const id = a.id && a.id > 0 ? a.id : next++;
      // Each kind of ask is built here field by field rather than passed along, so a page cannot send main
      // anything it did not mean to. That is also why a new field has to be added here to travel at all: a
      // delete-forever was asked for, agreed to by him in the question, and then quietly became a plain
      // delete on its way out of the page.
      if (a.which) port.files({ id, do: a.do, path: a.path, which: a.which });
      else if (a.name !== undefined) port.files({ id, do: a.do, path: a.path, name: a.name });
      else if (a.forever === true) port.files({ id, do: a.do, path: a.path, forever: true });
      else port.files({ id, do: a.do, path: a.path });
      return id;
    },
  };
}

export interface Files {
  open(path: string): void; // list this folder
  // This folder, listed again from the box, with where he is left exactly as it is: not the way back, not
  // the way forward, and not the filter he typed, because listing the same folder again is not going
  // anywhere. What F5 does, for the one other thing that asks for it: a command finishing in the terminal.
  again(quiet?: boolean): void;
  // The folders pinned on this tab's box, as main holds them. The pane is told; it never decides and never
  // writes: a pin lives in the locked list, which is main's alone (plan B2.4, B2.7).
  pinnedAre(paths: string[]): void;
  boxHasBeen(paths: string[]): void; // the folders every tab on this box has been in, newest first
  // How wide the pane has to be for its columns to fit: told whenever that changes, so a tab can open wide
  // enough for them rather than at a width with no relation to them (his, 2026-12-22).
  onNeed(cb: (px: number) => void): void;
  emptyOldTrash(): void; // take what is older than the days this box keeps things out of its trash
  shown(): string; // the folder on screen now, as the box names it
  rows(): number;
  draw(): void;
}

export function startFiles(at: HTMLElement, port: TabPort, asker: Asker, openFile: (path: string, name: string, bytes: number) => void, layoutNow: () => { termZoom: number; filesShare: number } = () => ({ termZoom: 100, filesShare: 0.24 })): Files {
  let asking = 0; // the number of the listing being drawn; pages of any other are dropped
  let where = ''; // the folder as the box itself names it
  let asked = ''; // what was asked for, until the box says what it really is
  let rows: FileRow[] = [];
  let why = '';
  let busy = false;
  // A press of F5, or the menu's own line, is him asking: that one answers even when the folder is the
  // same, because a refresh that shows nothing at all looks like a key that does not work.
  let owedLoud = false;
  // A listing asked for by a command finishing is a question, not a move: nothing about where he is has
  // changed, and until the box answers there is no reason for the list in front of him to go anywhere. The
  // rows of such a listing are gathered here instead of in the drawn ones, and they are only swapped in if
  // the folder actually differs. That is why typing a command that lists nothing new leaves his scroll, his
  // chosen row and the row he was reading exactly where they were.
  let coming: FileRow[] | null = null;
  let comingSpace: { total: number; free: number } | null = null;
  let comingWhy = '';
  // How often a finished command may make this pane ask the box for its folder again.
  const AGAIN_APART_MS = 500;
  let askedAgainAt = 0;
  let owedAgain = false; // a command finished while a listing was on its way: it is listed again when that lands
  let againSoon: ReturnType<typeof setTimeout> | null = null;
  // The folders pinned on this box, newest first, exactly as main holds them.
  let pinned: string[] = [];
  let boxBeen: string[] = [];
  // What the columns need, worked out from the widths the grid itself resolved as it drew, never from text
  // measured by hand. The name counts at its floor, or at the width he dragged it to, and not at the longest
  // name in this folder: a folder of long names still scrolls, as he decided (2026-11-18 night), and a pane
  // that grew to every long name it was shown would be a pane that never sits still.
  let needTold: ((px: number) => void) | null = null;
  let needSaid = 0;
  // What the width was settled for: the list's size, which columns are shown and the widths he dragged, which
  // are his choices, and the pane follows them. Not the folder: between a folder's old rows going and its new
  // ones arriving the list is empty, the heads alone were measured, and the pane went to 379 px and back to
  // 451 on every folder he opened (2026-12-22). For that moment the caret and the pin at the end of the path
  // were 72 px from where they are, and a press aimed at the caret landed on the path.
  let needFor = '';
  const tellNeed = (): void => {
    if (!needTold) return;
    const list = el.list;
    const pane = at.closest('section') ?? at;
    const tracks = getComputedStyle(sheet).gridTemplateColumns.split(' ').map((t) => parseFloat(t)).filter((n) => Number.isFinite(n));
    if (tracks.length < 2 || list.clientWidth === 0) return;
    const em = parseFloat(getComputedStyle(grid).fontSize) || 12;
    const forWhat = `${em}|${tracks.length}|${JSON.stringify(widths)}`;
    if (forWhat === needFor) return;
    const nameAt = widths.name !== undefined ? Math.max(widths.name, SMALLEST) : 10 * em;
    // The head carries its own inset on the right, past the last column, as every row does.
    const inset = parseFloat(getComputedStyle(head).paddingRight) || 0;
    const sheetNeeds = tracks.reduce((a, b) => a + b, 0) - tracks[1]! + nameAt + inset;
    const around = pane.getBoundingClientRect().width - list.clientWidth;
    const need = Math.ceil(sheetNeeds + around + 2);
    // An empty list says only what the heads need: it is fitted, so an empty folder does not scroll, but it
    // does not settle the width. The first folder with rows in it does, and then the pane holds still.
    if (rows.length > 0) needFor = forWhat;
    if (Math.abs(need - needSaid) < 2) return;
    needSaid = need;
    needTold(need);
  };
  let space: { total: number; free: number } | null = null;
  // Where the keyboard stands in the list, held by the name of the row rather than by its number: pages keep
  // arriving and the sort moves rows about, and a person's place should not move with them.
  let standing = '';
  // Whether this folder's disk can hold a trash at all. Asked of the box when the folder changes, so the
  // delete question can say what pressing it will really do before he presses it.
  let noTrashHere = false;
  // The folder as it was at its last listing, and what has arrived since.
  let seenWhere = '';
  let seenWhen = new Map<string, number>();
  const justCame = new Set<string>();
  // What arrived in this folder since the last time it was listed. A command finishes, the folder lists
  // itself again, and the file it just wrote is one of fourteen names that all look alike: he had to hunt
  // for it by hand (his, 2026-11-23). The row is marked instead.
  //
  // In one place because a listing arrives by two roads: the quiet one gathered aside while he is looking
  // at the folder, and the loud one he asked for. This lived on the quiet road alone, so pressing F5, the
  // thing a person does when they are looking for what just appeared, was the one case it never answered.
  const noticeArrivals = (fresh: FileRow[]): void => {
    const came = new Set<string>();
    if (seenWhere === where && seenWhen.size > 0) {
      for (const r of fresh) {
        const was = seenWhen.get(r.name);
        if (was === undefined || r.mtime > was) came.add(r.name);
      }
      // A whole folder of new things is the first sight of a folder, not an arrival.
      if (came.size === fresh.length) came.clear();
    }
    if (came.size > 0) {
      justCame.clear();
      for (const n of came) justCame.add(n);
    } else if (seenWhere !== where) {
      justCame.clear();
    } else {
      // Nothing new. The mark stays: this folder lists itself again after every command he runs, and a
      // mark wiped by the next listing is a mark he never gets to see. Only what has gone is dropped.
      const here = new Set(fresh.map((r) => r.name));
      for (const n of [...justCame]) if (!here.has(n)) justCame.delete(n);
    }
    seenWhere = where;
    seenWhen = new Map(fresh.map((r) => [r.name, r.mtime]));
    // The floors follow the folder: a folder of megabyte files needs a wider size column than a folder of
    // bytes, and a column that was wide enough in the last folder is not the question.
    setTimeout(showWidths, 0);
    // What the pane believes has arrived, in a number a probe can read: a mark that is only a colour can
    // be measured as present when nothing drew it, and as absent when the stylesheet is the fault.
    el.list.dataset['came'] = String(justCame.size);
  };
  // Which rows are chosen, and the row a run of them is measured from. He asked for this against MobaXterm:
  // "i cant do select multiple files like mobaxterm". Names rather than rows, because the list is drawn
  // again on every answer from the box and a kept row would be a row that no longer exists.
  let chosen = new Set<string>();
  let anchor = '';
  let said = ''; // the answer to a press that opened nothing, shown on the foot until the place moves
  // Files being brought over to the PC, by the number of the ask that is bringing each. A tab may be bringing
  // more than one at a time, and the strip at the foot says what each is doing.
  type Bringing = { name: string; from: string; way: 'in' | 'out'; got: number; of: number; began: number; at: number; rate: number; landed: string; mark: string; markWhy: string; renamed: string; replaced: boolean; asking: string; tookUpAt: number; ended: string; canDrag: boolean; folder?: boolean };
  const bringing = new Map<number, Bringing>();
  // Files chosen in one go that have not had their turn yet, and how many were past what one chooser may
  // hand over. Both are main's count, not the window's: the window only says them.
  let waitingToSend = 0;
  // Files fetched only so they can be carried out of the window (plan B4.5). A press on a small file starts
  // one; it is not a download and gets no line of its own in the strip, because a person who presses a row is
  // not asking for a transfer, only reaching for the file.
  const carryReady = new Map<string, number>(); // the box's name for it, and the ask that fetched it
  const carryGoing = new Map<number, string>(); // asks still fetching, by the name they are fetching

  const el = {
    path: document.createElement('div'),
    list: document.createElement('div'),
    foot: document.createElement('div'),
    moving: document.createElement('div'),
  };
  // The path as a bar of steps, each one a folder he can press to go there (his, 2026-11-15 23:50, and the
  // biggest gap §5.1 had). It was one line of text with the whole path in it, so the only way back up was
  // the `..` row or the way-back button, one folder at a time.
  //
  // Each step is a real button and the separators between them are not: pressing the slash between two
  // folders is not pressing either of them. Read end to end the bar still spells the path out, which is
  // what it always said and what every probe over it reads.
  el.path.className = 'fb-path';
  el.path.id = 'fb-path';
  el.path.setAttribute('role', 'group');
  el.path.setAttribute('aria-label', 'The folders this one is inside');
  const here = document.createElement('div');
  here.className = 'fb-here';
  // Sending a file into the folder on screen. It sits beside the folder's own name, because that is what it
  // acts on, and it says what it does with a glyph before a word (BUILD-RULES 2.1).
  // Sending a file into this folder, making a folder and opening the trash were three glyph buttons beside the
  // path. They are gone (his, 2026-11-18 night): he would never press them, and each already has a home under
  // the right button, where the thing it acts on is what was pressed. What is left is what they did.
  el.list.className = 'fb-list';
  el.list.id = 'fb-list';
  el.list.setAttribute('role', 'listbox');
  el.list.setAttribute('aria-label', 'Files on the box');
  // It holds several at once, and a list that does not say so is read as holding one choice whatever it then
  // does, so the three gestures read as broken rather than as working.
  el.list.setAttribute('aria-multiselectable', 'true');
  el.foot.className = 'fb-foot';
  el.foot.id = 'fb-foot';
  el.moving.className = 'fb-moving';
  el.moving.id = 'fb-moving';
  // The trash of the disk this folder is on. It sits beside the folder's name because it belongs to the disk
  // that folder is on, not to the window.
  // One way out of the trash, because every way in offers it and two ways to leave a view is how a view ends up
  // half-left.
  const shutTrash = (): void => {
    bin = { open: false, where: '', rows: [], busy: false, said: bin.said, state: '' };
    draw();
  };
  const toggleTrash = (): void => {
    if (bin.open) shutTrash();
    else openTrash();
  };
  // Narrowing the list to what is being looked for, and saying what the list is ordered by. Both sit on a
  // strip of their own under the folder's name: putting them beside it would push the folder's name about as
  // the order changed, and the folder's name is the one thing on this pane that must not move.
  // Finding something in this folder: a glyph beside Name, not a row of its own (his, 2026-11-18 night). A
  // field that is there all day takes a row from the list for a thing he does for a few seconds at a time.
  // It opens on a press, filters as he types exactly as it did, and Escape closes it and clears it.
  const find = document.createElement('div');
  find.className = 'fb-find';
  const findField = document.createElement('input');
  findField.type = 'text';
  findField.id = 'fb-find';
  findField.className = 'fb-find-field';
  findField.placeholder = 'Find in this folder';
  findField.setAttribute('aria-label', 'Show only things whose name holds this');
  findField.spellcheck = false;
  findField.autocomplete = 'off';
  findField.addEventListener('input', () => {
    only = findField.value;
    standing = ''; // the row the keyboard stood on may be hidden now; it is settled again from what is drawn
    chosen = new Set(); // and nothing of the folder just left stays chosen in the one just opened
    anchor = '';
    draw();
  });
  // Escape clears it and gives the list back, which is the way out a person reaches for first.
  findField.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    shutFind();
    el.list.focus();
  });
  const clearFind = document.createElement('button');
  clearFind.className = 'fb-stop';
  clearFind.id = 'fb-find-clear';
  clearFind.type = 'button';
  clearFind.title = 'Show everything in this folder again';
  clearFind.setAttribute('aria-label', 'Show everything in this folder again');
  clearFind.append(glyph('close'));
  clearFind.addEventListener('click', () => shutFind());
  find.append(findField, clearFind);
  // The glyph that opens it, in the head beside the name: the place a person looks for a search in a list of
  // files. Open it and the Name head steps aside for the field; close it and the head comes back.
  const findBtn = document.createElement('button');
  findBtn.className = 'fb-find-open';
  findBtn.id = 'fb-find-open';
  findBtn.type = 'button';
  findBtn.title = 'Find something in this folder';
  findBtn.setAttribute('aria-label', 'Find something in this folder');
  findBtn.setAttribute('aria-expanded', 'false');
  findBtn.append(glyph('search'));
  let finding = false;
  const showFind = (): void => {
    find.hidden = !finding;
    findBtn.setAttribute('aria-expanded', finding ? 'true' : 'false');
    findBtn.dataset['on'] = finding ? 'yes' : 'no';
  };
  const shutFind = (): void => {
    if (!finding) return;
    finding = false;
    // It clears itself as it closes: a filter still on behind a closed field is a folder that looks empty
    // for no reason anyone can see (his, 2026-11-18 night).
    const had = only !== '';
    only = '';
    findField.value = '';
    showFind();
    if (had) draw();
  };
  const openFind = (): void => {
    if (bin.open) return;
    finding = true;
    showFind();
    findField.focus();
    findField.select();
  };
  findBtn.addEventListener('click', () => {
    if (finding) shutFind();
    else openFind();
  });
  // One button a column: pressing the one already in use turns the order around, which is how every file list
  // a person has used behaves (BUILD-RULES 2.13: reuse, never reinvent).
  // Who owns a file, as the box says it: the name when it gave one in words, the number when it gave only a
  // number, and nothing at all when it said neither. An owner of 0 is root on every Unix box there is, so a
  // box that said nothing must never come out as root (on his own screen MobaXterm shows both, root for one
  // file and 1000 for another, which is exactly this).
  const ownerOf = (r: FileRow): string => (r.owner !== undefined && r.owner !== '' ? r.owner : r.hasid === true && r.uid !== undefined ? String(r.uid) : '');
  const byBtns: { what: By; btn: HTMLButtonElement; label: HTMLSpanElement }[] = (['name', 'size', 'changed', 'owner'] as By[]).map((what) => {
    const btn = document.createElement('button');
    btn.className = 'fb-by';
    btn.id = `fb-by-${what}`;
    btn.type = 'button';
    // The Name head's own glyph goes in the column the rows put their file glyph in, not in front of the
    // word: with it inside the name's column the word began a glyph's width right of every name under it,
    // and a head that does not line up with its column is a head he reads twice (his, 2026-11-18 night, and
    // again on 2026-11-19 looking at the built window). The other three sit over numbers and words that are
    // not the name, so their glyph stays where it is.
    if (what !== 'name') btn.append(glyph(what === 'size' ? 'size' : what === 'owner' ? 'user' : 'clock'));
    const label = document.createElement('span');
    label.textContent = what === 'name' ? 'Name' : what === 'size' ? 'Size' : what === 'owner' ? 'Owner' : 'Modified';
    btn.append(label);
    // An arrow of its own on the column the list is ordered by, pointing the way it is ordered. The column's
    // own glyph used to be flipped to say this, which asks a person to remember which way up a clock or a
    // stack of lines belongs; an arrow is the one shape that says a direction by itself.
    const arrow = glyph('up');
    arrow.classList.add('fb-by-way');
    btn.append(arrow);
    btn.addEventListener('click', () => {
      // The same column again turns the order around; another column starts it the way that column is usually
      // read: names from A, sizes biggest first, times newest first.
      if (by === what) down = !down;
      else {
        by = what;
        down = what !== 'name' && what !== 'owner';
      }
      sort(rows);
      draw();
    });
    return { what, btn, label };
  });
  // The heads of the columns, each one over the column it orders, which is where every file list a person has
  // used puts them. They were buttons in the tools row before, so a list of files had no columns at all and
  // the one column on the right said whatever the order was, which is a column that cannot be read against
  // anything. The ids are the ones they already had, because what they do has not changed.
  const head = document.createElement('div');
  head.className = 'fb-head';
  head.id = 'fb-head';
  const headSpacer = document.createElement('span');
  headSpacer.className = 'fb-head-glyph';
  headSpacer.append(glyph('name'));
  // ---- Columns he can drag ----
  //
  // His, 2026-11-19, with his own MobaXterm beside it: a column whose width is fixed is a column that is
  // either wasting room or cutting a name, and which it is changes with every folder. Each head sits in a
  // cell of its own with a grip on its right edge, so a press on the grip is not a press on the head: one
  // orders the list and the other changes its shape, and they are different things.
  //
  // A width is remembered for every tab and every morning, because a column he set and found reset is a
  // column he has to set again (his own rule about a tab's name, 2026-11-18 night).
  const COLS = ['name', 'size', 'changed', 'owner'] as const;
  type Col = (typeof COLS)[number];
  const SMALLEST = 44; // the narrowest a column goes: under this a head's own word has nowhere to be
  let widths: Partial<Record<Col, number>> = {};
  // The columns he has turned off, his own choice under the right button on the head. Name is never one of
  // them: a list of files without their names is not a list. He asked for Owner and then asked whether it
  // was worth its width, which is a question about this one column that every column can be asked, so it is
  // answered for all of them at once rather than by Berth deciding which ones he is allowed.
  // What can be turned off: the three columns, and the clock inside Modified, which is not a column but is
  // switched off the same way and saved in the same place.
  type Off = Exclude<Col, 'name'> | 'time';
  let off = new Set<Off>();
  // How wide a column has to be to show what is in it is a question the browser can answer exactly, and
  // every way of asking it anywhere else was wrong by a few pixels: a canvas told the same font measured it
  // seven pixels short of the page, and adding up the head's glyph, arrow, paddings and parting line by
  // hand was short by the padding the columns were given when they were made to touch. A track of
  // max-content is the real answer, worked out by the thing that draws it, over the head and every row at
  // once. Nothing here measures text any more.
  const showWidths = (): void => {
    // The glyph's track is the glyph's own width plus the row's left inset, because a row is a subgrid of
    // the sheet and its padding comes out of its own first track: the glyph starts at the padding and the
    // next column still stands where the sheet put it, so with a track of 1.25em the glyph ran past its
    // own column and sat against the first letter of the name. That is the no space he saw. The track is
    // 1.25em for the glyph and .84em for the inset the row takes out of it.
    // Every column is its own width, the name included. The name was a fraction of whatever was left over,
    // which is why one grip moved every other column: widening the size took its room out of the name, and
    // what the name then was changed what the sheet was wide, so the whole row moved under his hand (his,
    // 2026-11-26: "you change one column and all others get fucked, and in mobaxterm its not like that").
    // It is not like that there because nothing there is a share. Each column holds the width it holds, a
    // row may be wider than the pane, and the pane scrolls sideways. A grip now moves its own column and
    // the columns after it shift along: not one of them changes width.
    // 1.25em for the glyph, .84em for the row's own inset that comes out of this track, and .9em of room
    // before the name, which was the grid's gap until the columns were made to touch.
    const tracks = ['2.99em'];
    for (const c of COLS) {
      if (c !== 'name' && off.has(c)) continue;
      const w = widths[c];
      // Never narrower than what the column has to show. A width he dragged, or one saved at another text
      // size, could be under the column's own content: the head read "S." and a size read "74.0" with its
      // unit cut off, and nothing said a word (his, 2026-11-26, holding MobaXterm up beside it: "they fight
      // each other, they can't sit comfortably"). The floor is measured in the text the cells are actually
      // in, so zooming the list carries the columns out with it instead of cutting what is in them.
      // MobaXterm's columns cannot be squeezed under their content either.
      // The name is the one column a grip may take under its content, because a name is the one thing here
      // that can be any length at all; it ends in an ellipsis then, as MobaXterm's does. Left alone it is
      // what its own names ask for, with no ceiling: a folder of long names makes a row wider than the pane
      // and the pane scrolls to it, which is what it did before and what MobaXterm does. The floor is 10em,
      // so a folder of very short names still opens a column worth dragging.
      if (c === 'name') {
        tracks.push(w === undefined ? 'minmax(10em, max-content)' : `${Math.max(w, SMALLEST)}px`);
        continue;
      }
      // minmax with max-content as the floor is the whole of what MobaXterm does that Berth did not: where
      // the content is wider than the width he dragged, the content wins and nothing is ever cut.
      tracks.push(w === undefined ? 'max-content' : `minmax(max-content, ${Math.max(w, SMALLEST)}px)`);
    }
    grid.style.setProperty('--cols', tracks.join(' '));
    requestAnimationFrame(tellNeed);
    at.dataset['off'] = [...off].join(' ');
  };
  const saveWidths = (): void => port.columns({ ...widths }, [...off]);
  const headCell = (what: Col, btn: HTMLButtonElement): HTMLElement => {
    const cell = document.createElement('span');
    cell.className = `fb-head-cell fb-head-${what}`;
    cell.append(btn);
    // The name's head also carries the way to find something in this folder, and the field it opens, both in
    // its own cell: the field then has the name column's width to be in and takes no row of its own.
    if (what === 'name') {
      cell.append(findBtn, find);
      find.hidden = true;
    }
    const grip = document.createElement('span');
    grip.className = 'fb-grip';
    grip.id = `fb-grip-${what}`;
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', `How wide the ${what === 'changed' ? 'modified' : what} column is`);
    grip.title = 'Drag to change this column. Double-click to put it back';
    const widthNow = (): number => Math.round(cell.getBoundingClientRect().width);
    const setTo = (px: number): void => {
      // What he asked for, written down as he asked for it. A value column dragged under its own content is
      // held up by its own track, so it stops where its content does and nothing is cut; the name is the one
      // that may go under, and ends in an ellipsis there.
      widths[what] = Math.max(SMALLEST, Math.round(px));
      showWidths();
    };
    grip.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.button !== 0) return;
      // The press is the grip's and nobody else's: not the head's, which would order the list, and not the
      // list's, which would start a band across the rows.
      e.preventDefault();
      e.stopPropagation();
      const from = e.clientX;
      const was = widthNow();
      grip.dataset['on'] = 'yes';
      const move = (m: MouseEvent): void => setTo(was + (m.clientX - from));
      const done = (): void => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', done);
        delete grip.dataset['on'];
        saveWidths();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', done);
    });
    // Back to its own size, which is the width its contents ask for: the one thing a drag cannot give back.
    grip.addEventListener('dblclick', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      delete widths[what];
      showWidths();
      saveWidths();
    });
    // And from the keyboard, because a grip only a mouse can reach is a grip half the window cannot use.
    grip.addEventListener('keydown', (e: KeyboardEvent) => {
      const by = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
      if (by === 0 && e.key !== 'Home') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Home') delete widths[what];
      else setTo(widthNow() + by);
      showWidths();
      saveWidths();
    });
    cell.append(grip);
    return cell;
  };
  head.append(headSpacer, ...byBtns.map((b) => headCell(b.what, b.btn)));
  // Which columns are there at all, under the right button on the head, which is where every file list a
  // person has used puts it. Each line says what pressing it does rather than carrying a tick: a tick is a
  // state to read, and a verb is a thing to press.
  head.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const lines: MenuLine[] = [];
    const flip = (c: Off): void => {
      if (off.has(c)) off.delete(c);
      else off.add(c);
      showWidths();
      saveWidths();
      draw();
    };
    for (const c of ['size', 'changed', 'owner'] as const) {
      const word = c === 'changed' ? 'Modified' : c === 'size' ? 'Size' : 'Owner';
      const gone = off.has(c);
      lines.push({
        glyph: c === 'size' ? 'size' : c === 'owner' ? 'user' : 'clock',
        label: gone ? `Show ${word}` : `Hide ${word}`,
        id: `fb-menu-col-${c}`,
        run: () => flip(c),
      });
      // Under Modified, and only while Modified is on screen: the clock inside it. A column that is not
      // there has no inside to offer, and a line that acts on nothing he can see is a line that confuses.
      if (c === 'changed' && !gone) {
        lines.push({
          glyph: 'clock',
          label: off.has('time') ? 'Show the time' : 'Hide the time',
          id: 'fb-menu-col-time',
          run: () => flip('time'),
        });
      }
    }
    openMenu(at, e.clientX, e.clientY, lines, glyph);
  });
  let recentOpen = false;
  const recentBtn = document.createElement('button');
  recentBtn.className = 'fb-way fb-recent-btn';
  recentBtn.id = 'fb-recent';
  recentBtn.type = 'button';
  recentBtn.title = 'The folders this tab has been in';
  recentBtn.setAttribute('aria-label', 'The folders this tab has been in');
  recentBtn.append(glyph('recent'));
  recentBtn.addEventListener('click', () => {
    recentOpen = !recentOpen;
    typing = recentOpen;
    said = '';
    draw();
  });
  // Pinning the folder on screen, on this box. It sits in the field with the path, because that is what it
  // acts on. His own decision that a pin belongs to the box (2026-11-20): a path belongs to a box's own
  // disk, so one kept Berth-wide would offer folders that are not there where he stands.
  const pinBtn = document.createElement('button');
  pinBtn.className = 'fb-pin';
  pinBtn.id = 'fb-pin';
  pinBtn.type = 'button';
  pinBtn.append(glyph('pin'));
  pinBtn.addEventListener('click', () => {
    const now = where || asked;
    if (now === '') return;
    // The view asks and main decides: it holds the list, it says what a folder may be called, and it hands
    // the box back with its folders on it. Nothing here is written down by this page.
    port.pinFolder(now, !pinned.includes(now));
  });
  // The path and the caret that opens the folders above it are one field, with one edge around both: two
  // things side by side inside one border is what a person already reads as a field with a dropdown.
  const field = document.createElement('div');
  field.className = 'fb-field';
  field.id = 'fb-field';
  field.append(el.path, pinBtn, recentBtn);
  // The two arrows are off the bar (his, 2026-11-21: "who uses those?"). The ways themselves are untouched:
  // the mouse's own back and forward buttons, and Alt with an arrow. What the bar carries is the path.
  here.append(field);
  const recentAt = document.createElement('div');
  recentAt.className = 'fb-recent-menu';
  recentAt.id = 'fb-recent-menu';
  // The heads and the rows are wrapped in one thing, because what gives way when there is not enough room
  // across is measured against the list's own size, and the pane holds other rows that the zoom never touches.
  const grid = document.createElement('div');
  grid.className = 'fb-grid';
  grid.id = 'fb-grid';
  // One sheet inside the list, holding the head and every row. The list is what scrolls; the sheet is as wide
  // as its widest row and never narrower than the pane, so every row is the same width as every other. Without
  // it each row is only as wide as the pane, and a short row's chosen band stopped at the pane's edge while
  // the list was scrolled sideways: a row chosen edge to edge that does not reach the edge.
  const sheet = document.createElement('div');
  sheet.className = 'fb-sheet';
  sheet.id = 'fb-sheet';
  el.list.append(sheet);
  grid.append(el.list);
  showWidths();
  // The head lives inside the list, not above it. The list is the one thing that scrolls, in both directions,
  // and a head outside it would have to be kept in step by a listener, which is a frame behind by definition:
  // a column and its own name coming apart for a frame is the fault this is here to prevent. Sticky holds it
  // at the top while the rows run under it, and it scrolls sideways with them for nothing.
  // The list of paths opens over the list of files, from under the bar, and moves nothing: it was a row of
  // the pane of its own, so opening it pushed every file down by its own height (his, 2026-12-22).
  here.append(recentAt);
  at.append(here, grid, el.moving, el.foot);

  // ---- How big this pane's text is ----
  // His own words about MobaXterm: the terminal zooms and the file browser does not, and that annoys him.
  // The pane has its own size, apart from the terminal's, because the two are read for different things: a
  // folder of long names wants room across, a terminal wants lines down. It is this tab's own and lasts as
  // long as the tab, and it is kept between runs with the tab itself: a tab that comes back comes back the
  // size he left it.
  const SIZES = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
  let sizeAt = SIZES.indexOf(1);
  const setSize = (to: number, say: boolean): void => {
    const next = Math.min(SIZES.length - 1, Math.max(0, to));
    // A press that changes nothing still answers, or a person at either end presses again and again into
    // silence wondering whether the key is reaching the window at all (BUILD-RULES 2.18).
    if (next === sizeAt && say) {
      // A press that changes nothing says why it changed nothing, and the three reasons are different: it is
      // as small as it goes, as large as it goes, or already at its own size.
      said = next === 0 ? 'Smallest size' : next === SIZES.length - 1 ? 'Largest size' : 'Already at its own size';
      draw();
      return;
    }
    sizeAt = next;
    at.style.setProperty('--fb-size', String(SIZES[sizeAt]));
    at.dataset['size'] = String(Math.round(SIZES[sizeAt]! * 100));
    // A size he set himself is written down with the tab, so the tab that comes back on the next start comes
    // back the size he left it (2026-11-21, his). A size that merely arrived with the settings is not his
    // doing and is not written down as if it were.
    if (say) port.paneSize(SIZES[sizeAt]!);
    // What size the list is at is on screen in the rows themselves; the status row is not a commentary.
    draw();
  };
  at.style.setProperty('--fb-size', '1');
  at.dataset['size'] = '100';
  // Where this tab's list starts, from the settings. The nearest of the sizes this pane has, so that the keys
  // step from it rather than from somewhere between two of them.
  port.onSettings((s) => {
    const want = typeof s?.paneSize === 'number' && s.paneSize >= 0.5 && s.paneSize <= 3 ? s.paneSize : 1;
    let near = SIZES.indexOf(1);
    for (let i = 0; i < SIZES.length; i++) if (Math.abs(SIZES[i]! - want) < Math.abs(SIZES[near]! - want)) near = i;
    setSize(near, false);
    // The widths he dragged, in this tab as in every other: a column that is one width here and another
    // there is a column he has to read twice. A width this tab is already holding is replaced, so the tab he
    // dragged it in and the tab beside it end up the same.
    const came = (s?.columns ?? {}) as Partial<Record<Col, number>>;
    const kept: Partial<Record<Col, number>> = {};
    for (const c of COLS) {
      const at = came[c];
      if (typeof at === 'number' && Number.isFinite(at) && at >= SMALLEST && at <= 4000) kept[c] = Math.round(at);
    }
    widths = kept;
    const gone = (s?.columnsOff ?? []) as Off[];
    off = new Set(gone.filter((c) => c === 'size' || c === 'changed' || c === 'owner' || c === 'time'));
    showWidths();
    draw();
  });
  // The path, and every folder above it. He asked for a way to change folders from the path itself, the way
  // MobaXterm's path carries a list: the caret beside it already opens the folders this tab has been in, and
  // this is the other half, the folders this one is inside. A left press opens it too, because a path that
  // can be pressed and does nothing is worse than one that cannot.
  //
  // What is deliberately NOT here: anything that types into his shell. "Open this folder in the terminal" is
  // in his own reference menu and cannot be in this one, because nothing in this app is ever typed into a
  // shell by the app (plan B2.5, his rule of 2026-11-15).
  const pathMenu = (x: number, y: number): void => {
    const now = where || asked;
    const lines: MenuLine[] = [];
    const up: string[] = [];
    for (let f = parent(now); f !== ''; f = parent(f)) {
      up.push(f);
      if (up.length >= 12) break;
    }
    for (const f of up) lines.push({ glyph: 'up', label: f, run: () => goTo(f) });
    if (up.length > 0) lines.push({ apart: true });
    lines.push({ glyph: 'copy', label: 'Copy this folder\u2019s path', run: () => void port.copy(now), id: 'fb-menu-copy-path' });
    lines.push({ glyph: 'send', label: 'Send a file here', run: () => send() });
    openMenu(at, x, y, lines, glyph);
  };
  el.path.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    pathMenu(e.clientX, e.clientY);
  });
  // A press on the bar itself, beside the steps, opens it for typing: "why i cant type in this path" (his,
  // 2026-11-21). A press on a step is still that step. The caret opens the same field with the list of
  // paths under it.
  field.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0 || bin.open) return;
    const on = e.target as HTMLElement | null;
    // A step, the pin or the caret answers for itself; anywhere else in the field is a press to type a path.
    // Anywhere else means anywhere: it was the field and the path's own strip only, so a press on a '/'
    // between two steps, or on anything else ever put in the bar, did nothing at all (his, 2026-12-22).
    if (!on || on.closest('button, input, .fb-recent-menu')) return;
    e.preventDefault();
    typing = true;
    said = '';
    draw();
  });
  

  // What a double press means, decided by the list from the name under the pointer. MobaXterm opens a folder
  // or a file on a double press and that is what his hands do; Berth bound it to the row element with
  // `dblclick`, and the first press of the pair redraws the list, so the element the browser needed for the
  // second press no longer existed and the pair was never one. He pressed a folder five times and nothing
  // opened. The two presses are counted here instead, by name and by the clock, so a list that rebuilt
  // itself in between changes nothing.
  //
  // 500 ms is what Windows itself calls a double click by default.
  const PAIR_MS = 500;
  let pressedName = '';
  let pressedAt = 0;
  // A press that turned into a drag was never a click, so it is no half of a pair. Windows counts it the
  // same way: once the hand pulls, the gesture is a drag and nothing else. Without this, dragging two files
  // out of one folder opened the second one in the viewer, because the two presses that began the two drags
  // fell inside half a second of each other (his, 2026-11-23: "this shit keeps opening so fast").
  const notAClick = (): void => {
    pressedName = '';
    pressedAt = 0;
  };
  el.list.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return;
    const onRow = (e.target as HTMLElement | null)?.closest<HTMLElement>('.fb-row');
    const name = onRow?.dataset['name'] ?? '';
    if (name === '') {
      pressedName = '';
      return;
    }
    const now = performance.now();
    if (pressedName === name && now - pressedAt <= PAIR_MS) {
      // A pair is spent once. Three presses are one open and then a fresh first press, never two opens.
      pressedName = '';
      pressedAt = 0;
      if (bin.open) return; // the trash is its own list: a row in it is put back, not opened
      opener(name)?.();
      return;
    }
    pressedName = name;
    pressedAt = now;
    // The keys that act on the row the list stands on are the list's own, so they are only answered while
    // the list has the keyboard. A press used to leave the keyboard wherever it was, so F2 on a file he
    // had just pressed did nothing at all. A press puts the list in hand, as every list does.
    const stop = el.list.querySelector<HTMLElement>('.fb-row[tabindex="0"]');
    if (stop && document.activeElement !== stop) stop.focus({ preventScroll: true });
  });

  // The right button, on the list. There was no menu anywhere in this app: not on a file, not on a folder,
  // not on the empty part of a list, which he called one of the biggest gaps. What is in it is decided by
  // what the press came down on, as his own reference menus do: a folder's and a file's are not the same.
  el.list.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    const onRow = (e.target as HTMLElement | null)?.closest<HTMLElement>('.fb-row');
    const name = onRow?.dataset['name'] ?? '';
    // The trash draws its rows into the same list, with the same class and the same data-name, so without
    // this the menu for a folder's files opened on top of it: Bring it over, Rename, Delete, every one of
    // them aimed at a name in the folder behind rather than at the thing under the pointer. What the trash
    // offers is what the trash can really do. There is no "delete for good" here: the view is told what a
    // trashed thing is called inside the trash and where it came from, and never where the trash itself is,
    // so that menu line would be a delete aimed at a path this side of the app guessed at.
    if (bin.open) {
      const t = name === '' ? undefined : bin.rows.find((x) => x.name === name);
      const binLines: MenuLine[] = [];
      if (t !== undefined) {
        binLines.push({ glyph: 'back', label: 'Put it back where it was', run: () => putBack(t.name), id: 'fb-menu-back' });
        binLines.push({ apart: true });
        binLines.push({ glyph: 'copy', label: 'Copy where it came from', run: () => void port.copy(t.from) });
        binLines.push({ apart: true });
      }
      if (bin.rows.length > 0) binLines.push({ glyph: 'bin', label: `Empty what is older than ${TRASH_DAYS} days`, danger: true, run: () => emptyTrash(), id: 'fb-menu-empty' });
      binLines.push({ glyph: 'folder', label: 'Back to the folder', run: () => shutTrash(), id: 'fb-menu-leave-bin' });
      openMenu(at, e.clientX, e.clientY, binLines, glyph);
      return;
    }
    const r = name === '' || name === '..' ? undefined : rows.find((x) => x.name === name);
    // Several, when the press came down on one of them: the menu is about all of them, which is why a right
    // press on a chosen row leaves what is chosen alone.
    const several = r !== undefined && chosen.has(r.name) && chosen.size > 1 ? names().filter((n) => chosen.has(n)) : [];
    const lines: MenuLine[] = [];
    if (several.length > 0) {
      const bytes = rows.filter((x) => several.includes(x.name) && x.kind === 'file').reduce((n, x) => n + x.size, 0);
      lines.push({ glyph: 'bring', label: `Download ${several.length} files`, keys: 'Ctrl+S', run: () => { for (const n of several) bring(n); } });
      lines.push({ apart: true });
      lines.push({ glyph: 'copy', label: 'Copy their paths', run: () => void port.copy(several.map((n) => join(where || asked, n)).join('\n')) });
      lines.push({ glyph: 'size', label: `${size(bytes)} in ${several.length} chosen`, run: () => { said = `${several.length} chosen, ${size(bytes)}`; draw(); } });
      lines.push({ apart: true });
      lines.push({ glyph: 'bin', label: `Delete ${several.length}`, keys: 'Delete', danger: true, run: () => askToDelete(several), id: 'fb-menu-delete' });
    } else if (r !== undefined) {
      if (r.kind === 'folder') lines.push({ glyph: 'folder', label: 'Open', keys: 'Enter', run: () => goTo(join(where || asked, r.name)) });
      if (r.kind === 'file') lines.push({ glyph: 'file', label: 'Open', keys: 'Enter', run: () => openFile(join(where || asked, r.name), r.name, r.size) });
      // A folder too, since 2026-11-26, which it never was: Download was refused on one outright, and that
      // was a gap against MobaXterm rather than anybody's decision. Main decides it is a folder from the
      // box's own answer and walks it from there; this line only says which name he pressed.
      if (r.kind === 'file' || r.kind === 'folder') lines.push({ glyph: 'bring', label: 'Download', keys: 'Ctrl+S', run: () => bring(r.name), id: 'fb-menu-bring' });
      lines.push({ apart: true });
      lines.push({ glyph: 'rename', label: 'Rename', keys: 'F2', run: () => askToRename(r.name) });
      lines.push({ glyph: 'copy', label: 'Copy its path', run: () => void port.copy(join(where || asked, r.name)) });
      if (r.kind === 'file') lines.push({ glyph: 'sum', label: "The box's own hash", keys: 'Ctrl+H', run: () => askHash(r.name, 'sha256') });
      lines.push({ apart: true });
      lines.push({ glyph: 'bin', label: 'Delete', keys: 'Delete', danger: true, run: () => askToDelete([r.name]), id: 'fb-menu-delete' });
    } else {
      // The empty part of the list, or the way up: the folder itself is what the menu is about.
      const up = parent(where || asked);
      if (up !== '') lines.push({ glyph: 'up', label: 'The folder above', run: () => goTo(up) });
      lines.push({ glyph: 'refresh', label: 'List this folder again', keys: 'F5', run: () => listAgain(), id: 'fb-menu-again-list' });
      lines.push({ glyph: 'newfolder', label: 'New folder', run: () => askForFolder(), id: 'fb-menu-newfolder' });
      lines.push({ glyph: 'send', label: 'Send a file here', run: () => send() });
      lines.push({ apart: true });
      lines.push({ glyph: 'copy', label: 'Copy this folder\u2019s path', run: () => void port.copy(where || asked) });
      lines.push({ glyph: 'bin', label: 'What was deleted here', run: () => toggleTrash() });
      lines.push({ apart: true });
      // What he is looking at, made into what every tab opens as: this list's size, the terminal's zoom
      // and where the splitter sits. The column widths were already his everywhere. He asked for it by
      // pointing at a window rather than by naming numbers (2026-11-23), and it reaches the tabs already
      // open as well, because a default that only shows up in the next tab looks like nothing happening.
      lines.push({ glyph: 'size', label: 'Use this layout for every tab', id: 'fb-menu-layout', run: () => port.useThisLayout({ paneSize: SIZES[sizeAt]!, ...layoutNow() }) });
    }
    if (r !== undefined && !chosen.has(r.name)) {
      chooseOne(r.name);
      place(r.name);
      draw();
    }
    openMenu(at, e.clientX, e.clientY, lines, glyph);
  });

  // The right button on the strip of transfers. What is in it is what this side of the app can really do:
  // stop one that is moving, start a download again from the row that is still in the folder behind, and
  // clear away what has finished. **"Show where it landed" is deliberately not in it.** The view is told the
  // name a file landed under and never the folder it landed in, and showing it would mean a new thing main
  // does for a view: open a window of Windows' own at a path. That is a wider boundary than a menu line is
  // worth taking without him, so it is written down rather than guessed at.
  el.moving.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    const onRow = (e.target as HTMLElement | null)?.closest<HTMLElement>('.fb-moving-one');
    const ask = Number(onRow?.dataset['ask'] ?? '');
    const b = Number.isFinite(ask) && ask > 0 ? bringing.get(ask) : undefined;
    // Only a transfer that is moving is on the strip now, so the menu has the one thing that can be done to
    // one: cancel it. The lines that cleared away what had finished went with the lines that stayed there.
    if (b === undefined || b.ended !== '') return;
    openMenu(at, e.clientX, e.clientY, [{ glyph: 'close', label: 'Cancel this transfer', danger: true, run: () => asker.ask({ id: ask, do: 'cancel', path: '' }), id: 'fb-menu-stop' }], glyph);
  });

  // A press anywhere in this pane takes the keyboard. Both panes live in one window, and the terminal holds
  // the keyboard the moment it is used: pressing the file pane left it there, so F5 and F2 went to the box
  // and his shell printed a row of ~ for them. He pressed the browser, so the browser answers the keys.
  //
  // It is read after the press, not instead of it: a press on the find field or the path's own field is a
  // press on something that takes the keyboard itself, and taking it away again would be the pane fighting
  // the hand. So this only acts when nothing in the pane has it.
  el.list.tabIndex = -1;
  at.addEventListener('mousedown', () => {
    setTimeout(() => {
      if (at.contains(document.activeElement)) return;
      const stop = el.list.querySelector<HTMLElement>('.fb-row[tabindex="0"]');
      (stop ?? el.list).focus({ preventScroll: true });
    }, 0);
  });

  // The mouse's own back and forward buttons, which is how he moves through folders in every other window he
  // uses. They are taken on the pane rather than on the list, because they mean the same thing wherever in
  // the pane the pointer is standing.
  // Read at the press and not at the click. `auxclick` only happens when the press and the release are on
  // one element, and a press anywhere in this pane can redraw the list under the hand, so the click that
  // carried his back button was never raised at all. A press is a press.
  at.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 3 && e.button !== 4) return;
    if (e.button === 3) back();
    else forward();
    e.preventDefault();
  });
  // Alt and an arrow, which is the same pair of ways by the keyboard. Alt is the window's own, so this is
  // read before the list's own arrows, which move where it stands.
  at.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') back();
    else if (e.key === 'ArrowRight') forward();
    else return;
    e.preventDefault();
  });
  // Escape shuts the list of folders, wherever in the pane it is pressed.
  at.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (bin.open) {
      shutTrash();
      e.preventDefault();
      return;
    }
    if (!recentOpen) return;
    recentOpen = false;
    typing = false;
    draw();
    e.preventDefault();
  });

  // The keys, taken only while this pane has the focus: the terminal beside it has its own size and its own
  // keys, and a press meant for one must never move the other.
  at.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    const bigger = e.key === '+' || e.key === '=';
    const smaller = e.key === '-' || e.key === '_';
    const same = e.key === '0';
    if (!bigger && !smaller && !same) return;
    e.preventDefault(); // the browser's own zoom would take the whole view, terminal and all
    e.stopPropagation();
    setSize(same ? SIZES.indexOf(1) : sizeAt + (bigger ? 1 : -1), true);
  });
  // And the wheel, which is how a person who is already pointing at the list reaches for it.
  at.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      setSize(sizeAt + (e.deltaY < 0 ? 1 : -1), true);
    },
    { passive: false },
  );

  const ask = (a: FileAsk) => asker.ask(a);

  // Where a question is asked: the middle of the window, over everything, like every other question this
  // app asks. The delete asked at the foot of the pane and the dialogs of the window asked in the middle,
  // so two questions of the same kind stood in two places (his, 2026-11-21). The scrim lives on the page
  // itself rather than inside the pane, so the middle is the middle of the window and not of one pane.
  const middle = document.createElement('div');
  middle.className = 'fb-middle';
  middle.id = 'fb-middle';
  const askInTheMiddle = (panel: HTMLElement): void => {
    if (panel.parentNode !== middle) middle.replaceChildren(panel);
    if (middle.parentNode !== document.body) document.body.append(middle);
  };
  const nothingAsked = (): void => {
    if (middle.parentNode) middle.remove();
    middle.replaceChildren();
  };

  // Where this tab has been, and where it stands in that. He asked for it against MobaXterm, whose path bar
  // carries a list of everywhere it has been and is how he changes folders: "no drop down forward backward at
  // all ... this is very important for changing paths". It is this tab's own, as its list size and the grip's
  // share are, and it holds folders rather than rows.
  const been: string[] = [];
  let wasAt = -1;
  const MOST_KEPT = 60;
  // How many of them are offered on each side at once. The trail itself is longer than this; what is offered
  // is the part of it a person is going to press, and a list longer than the pane is a list he scrolls
  // through instead of reading.
  const MOST_SHOWN = 10;
  // goTo is what a press means: a new folder, so anything forward of here is no longer where he is going.
  // open on its own is the listing itself, used again by the box's own answers and by a retry, and those must
  // never write history: a folder listed again because something in it changed is not a place he went.
  // ---- The path as steps ----
  //
  // How many of the last folders are always shown when the path is too long for the bar, and how many
  // characters of path the bar holds before it folds at all. Measured against the field's own room rather
  // than guessed: the bar folds when the whole path would not fit, and the folded button carries the
  // folders it stands for in its own menu.
  const STEPS_SHOWN = 3;
  const PATH_FITS = 46;
  const stepBtn = (name: string, at: string, last: boolean): HTMLElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `fb-step${last ? ' fb-step-here' : ''}`;
    b.dataset['at'] = at;
    b.textContent = name;
    if (last) {
      // Where he already is. It is not a way to anywhere, so it does not invite a press: a control that
      // answers nothing is worse than no control (BUILD-RULES 2.18).
      b.disabled = true;
      b.setAttribute('aria-current', 'true');
    } else {
      b.title = at;
      b.setAttribute('aria-label', `Go to ${at}`);
      b.addEventListener('click', () => goTo(at));
    }
    return b;
  };
  // Typing a path, which is what his reference does the moment the caret is pressed: the bar becomes a
  // field holding the path, selected, and a list of the paths he has used drops under it. The field is
  // built once and kept, because the list redraws whenever a page of it lands and a field built again
  // under a hand loses the letters already typed into it.
  const typeField = document.createElement('input');
  typeField.className = 'fb-path-type';
  typeField.id = 'fb-path-type';
  typeField.type = 'text';
  typeField.spellcheck = false;
  typeField.autocomplete = 'off';
  typeField.setAttribute('aria-label', 'The folder to go to');
  let typing = false;
  const stopTyping = (): void => {
    typing = false;
    recentOpen = false;
    draw();
  };
  typeField.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const want = typeField.value.trim();
      typing = false;
      recentOpen = false;
      if (want === '' || want === (where || asked)) draw();
      else goTo(want);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopTyping();
    }
  });
  // A press anywhere else is an answer too: the field goes and the steps come back. Taken from the press
  // itself, before anything under it acts, and not from the field losing the keyboard (2026-12-22, his: it
  // went only with Escape). The list holds the keyboard where it is under a press, for its own reasons, so a
  // press on a row or on its empty part never took it from the field and the field never heard of it. The
  // field, its list of paths and the caret that opens them are its own; everything else is elsewhere.
  window.addEventListener('pointerdown', (e: PointerEvent) => {
    if (!typing) return;
    const on = e.target instanceof Node ? e.target : null;
    if (on && (typeField.contains(on) || recentAt.contains(on) || recentBtn.contains(on))) return;
    stopTyping();
  }, { capture: true });
  // Nothing closes it because the keyboard went somewhere for a moment. A press anywhere else closes it (the
  // window's own press, above), and so do Enter and Escape; closing it on the keyboard leaving as well could
  // only ever shut it under his hand, the moment anything took the keyboard after the press that opened it
  // (his, 2026-12-22: "it never opens").

  const drawSteps = (path: string): void => {
    // The trash is not a folder, so the bar does not pretend it is one. It used to go on showing the folder
    // while the list showed the trash, and there was nothing on screen that said which of the two he was
    // looking at: he read an empty trash as an empty /root, and the way out was a line in a menu.
    if (bin.open) {
      const out = document.createElement('button');
      out.type = 'button';
      out.className = 'fb-step fb-step-bin';
      out.id = 'fb-bin-bar';
      out.title = 'Back to the folder (Escape)';
      out.append(glyph('back'));
      const words = document.createElement('span');
      words.textContent = 'The trash on this disk: back to the folder';
      out.append(words);
      out.addEventListener('click', () => shutTrash());
      el.path.replaceChildren(out);
      return;
    }
    // While he is typing a path there are no steps: the bar is the field, with the path in it.
    if (typing) {
      if (typeField.parentNode !== el.path) {
        el.path.replaceChildren(typeField);
        typeField.value = path === '' ? '/' : path;
        typeField.focus();
        typeField.select();
      }
      return;
    }
    // The folder he is in is told by its own path and not by where it sits in a list: the steps are built
    // twice over (once to draw, once to decide what folds) and two runs of the same pure function hand back
    // equal steps that are not the same objects, so asking whether this one is the last of them by identity
    // answered no for every step and the bar had no "here" on it at all.
    const now = path === '' ? '/' : path;
    el.path.replaceChildren();
    const { shown, folded } = foldSteps(now, PATH_FITS, STEPS_SHOWN);
    shown.forEach((step, i) => {
      const first = i === 0;
      // No separator after the root: the root's own name is the separator, and two of them read as a path
      // that begins with a doubled slash.
      if (!first && el.path.lastElementChild?.getAttribute('data-at') !== '/') el.path.append(sep());
      el.path.append(stepBtn(step.name, step.at, step.at === now));
      // The folded ones sit where they belong: after the first step, before the rest.
      if (first && folded.length > 0) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'fb-step fb-step-more';
        more.id = 'fb-step-more';
        more.textContent = '\u2026';
        more.title = `${folded.length} more folders on the way here`;
        more.setAttribute('aria-label', `${folded.length} more folders on the way here`);
        more.setAttribute('aria-haspopup', 'menu');
        more.addEventListener('click', () => {
          const box = more.getBoundingClientRect();
          openMenu(at, box.left, box.bottom, folded.map((f) => ({ glyph: 'folder', label: f.at, run: () => goTo(f.at), id: `fb-step-folded-${f.at}` })), glyph);
        });
        el.path.append(more);
      }
    });
  };
  const sep = (): HTMLElement => {
    const s2 = document.createElement('span');
    s2.className = 'fb-sep';
    s2.setAttribute('aria-hidden', 'true');
    s2.textContent = '/';
    return s2;
  };

  // This folder, listed again from the box, with where he is left exactly as it is: not the way back, not
  // the way forward, and not the filter he typed, because listing the same folder again is not going
  // anywhere. What F5 does, and what a command finishing in the terminal asks for.
  //
  // It is never dropped, only put off. Not while the trash is open, because the trash is not a folder on
  // this disk and listing underneath it would throw away what he opened it to read. Not while a listing is
  // already on its way, because that one may have been asked for before the command changed anything and
  // taking it as current would leave him reading rows from before his own rm; it is owed and runs when that
  // listing lands. And never more often than twice a second, because a box printing prompts in a loop would
  // otherwise have Berth asking it for a listing per prompt; the one that arrives too soon waits out the
  // rest of the window rather than being thrown away. A refresh silently lost is a list he would act on.
  const listAgain = (quiet = false): void => {
    const folder = where || asked;
    if (folder === '' || bin.open) return;
    if (busy) {
      owedAgain = true;
      if (!quiet) owedLoud = true;
      return;
    }
    const left = AGAIN_APART_MS - (Date.now() - askedAgainAt);
    if (left > 0) {
      if (againSoon === null) {
        againSoon = setTimeout(() => {
          againSoon = null;
          listAgain(quiet && !owedLoud);
        }, left);
      }
      if (!quiet) owedLoud = true;
      return;
    }
    askedAgainAt = Date.now();
    const loud = owedLoud;
    owedLoud = false;
    open(folder, 0, true, quiet && !loud);
  };

  const goTo = (path: string): void => {
    if (path === '') return;
    if (been[wasAt] !== path) {
      been.splice(wasAt + 1);
      been.push(path);
      if (been.length > MOST_KEPT) been.shift();
      wasAt = been.length - 1;
    }
    open(path);
  };
  // A path pressed in the caret's list is a folder he went to, so it goes through goTo like any other: the
  // list used to move where he was standing inside the trail instead, which kept a forward half he could
  // walk back into. The list is of paths now and not of positions, so there is nothing to move to.
  const canBack = (): boolean => wasAt > 0;
  const canForward = (): boolean => wasAt >= 0 && wasAt < been.length - 1;
  const back = (): void => {
    // Out of the trash first: it is the place he is standing in, and the way back is what a hand reaches
    // for to leave anywhere.
    if (bin.open) {
      shutTrash();
      return;
    }
    if (!canBack()) {
      said = 'No folder before this';
      draw();
      return;
    }
    wasAt -= 1;
    open(been[wasAt]!);
  };
  const forward = (): void => {
    if (!canForward()) {
      said = 'No folder after this';
      draw();
      return;
    }
    wasAt += 1;
    open(been[wasAt]!);
  };

  const open = (path: string, keepTries = 0, keepFilter = false, quiet = false) => {
    // Nothing is written down here. The folder a tab opens in is already on its trail, because the pane's
    // own open is goTo: a seeding here looked like the fix for the way back leading nowhere and was
    // measured to change nothing (mutation-tested 2026-11-21). The loop he described between two paths was
    // the dead double press: with no way to open a folder he moved by the two way buttons alone, and those
    // two folders are all a trail holds when they are the only two he can reach.
    if (trying) {
      clearTimeout(trying);
      trying = null;
    }
    tried = keepTries;
    // A filter belongs to the folder it was typed in: carrying it into the next one would make that folder
    // look half empty for a reason a person has already stopped thinking about. Listing the same folder
    // again is not going anywhere, so there the filter is his and stays.
    if (keepTries === 0 && !keepFilter) {
      only = '';
      findField.value = '';
    }
    // What is chosen belongs to the folder it was chosen in, for the same reason. Going somewhere else kept the
    // names: the foot said "1 chosen" over a folder where nothing was, and a file of the same name there came
    // up chosen without his hand, so the next Delete or drag acted on it (found 2026-12-23). Listing the same
    // folder again is not going anywhere, and keeps them.
    // The last delete's verdict outside the trash ("Not deleted: a protected path") is about a file in the
    // folder left, and went along into every folder after it until the next delete; it goes with that folder.
    if (path !== (where || asked)) {
      chosen = new Set();
      anchor = '';
      if (!bin.open) bin.said = '';
    }
    // A transfer that has finished is not drawn any more, so it is kept rather than thrown away: it is what
    // marks a row as a file that is here on the PC, and that row is the only handle the file has for being
    // dragged out. They used to be dropped at every listing, and since a command finishing in the terminal
    // lists the folder again, a file he had just downloaded stopped being draggable on its own.
    // The map is capped so a tab left open all day does not grow without end; the oldest go first.
    const KEPT = 64;
    while (bringing.size > KEPT) {
      const oldest = [...bringing].find(([, b]) => b.ended !== '');
      if (!oldest) break;
      bringing.delete(oldest[0]);
    }
    if (asking !== 0) ask({ id: asking, do: 'cancel', path: '' }); // the one running is abandoned, not read on
    asking = asker.ask({ do: 'list', path });
    // And whether this folder's disk can keep a trash, because the delete question has to know before it is
    // asked. It rides with the listing rather than being asked when Delete is pressed: a question that has
    // to wait for the box before it can word itself is a question he presses twice.
    // Asked every time the folder is listed, not only when the path changes: whether a disk can keep a
    // trash is not fixed. Something can be put where the trash would go, a mount can come and go, and the
    // question he is shown has to be true of the box now, not of the box when he first opened this folder.
    asker.ask({ do: 'cantrash', path });
    asked = path;
    busy = true;
    if (quiet) {
      coming = [];
      comingSpace = null;
      comingWhy = '';
      return;
    }
    coming = null;
    where = '';
    rows = [];
    why = '';
    space = null;
    standing = '';
    said = '';
    draw();
  };

  // A listing can fail for a reason that is nothing to do with the folder: the first ask can land in the
  // moment before the link is ready, or the box can be busy. Those are tried again, a few times, a moment
  // apart, and the window says it is trying rather than leaving a person looking at a dead list with no way
  // to ask again. A reason that is the folder's own (it is not there, this account may not read it) is the
  // answer, and is not tried again.
  // Why a file could not be fetched for carrying, in words rather than in the one word the engine uses.
  const CARRY_WHY: Record<string, string> = {
    'too-big-to-carry': 'too big: use Download',
    'no-such-file': 'it is not there any more',
    denied: 'this account may not read it',
    'pc-denied': 'Berth folder not writable',
    'no-link': 'no link to the box',
    'no-answer': 'the box did not answer',
    failed: 'it could not be fetched',
  };
  const WORTH_ANOTHER_TRY = new Set(['unsupported', 'no-link', 'no-answer', 'failed']);
  const TRIES = 3;
  let tried = 0;
  let trying: ReturnType<typeof setTimeout> | null = null;

  port.onFilePage((p: FilePage) => {
    // More than one file was chosen: main sends them one at a time, and says how many are still waiting and
    // how many were past what one chooser may hand over. Both are read before anything else, because they
    // belong to the whole strip rather than to any one transfer.
    if (typeof p.waiting === 'number') waitingToSend = p.waiting;
    // Files he chose that one chooser could not hand over are said on the status row, not kept as a line
    // under the list: the strip holds what is moving and nothing else, and a file he chose and did not get
    // is a thing that happened once, not a thing that is going on.
    if (typeof p.tooMany === 'number' && p.tooMany > 0) {
      said = `${p.tooMany} not sent: ${MOST_AT_ONCE} at most`;
    }
    // What was waiting has been dropped, because a person asked for it to be: it is said, so the button that
    // did it says what it did, and nothing else on this page is about a file at all.
    // A file fetched only to be carried. Its pages never become a transfer line: what a person sees is the row
    // becoming draggable, and one line saying what is happening while they wait (BUILD-RULES 2.18).
    if (p.carrying === true) {
      const what = carryGoing.get(p.id) ?? '';
      if (p.draggable === true && what !== '') {
        carryReady.set(what, p.id);
        carryGoing.delete(p.id);
        // A file that is here says so on its own row, by the hand it shows. The one word is for the fetch
        // he started by trying to drag it: he is waiting on that one, and silence there is what sent him
        // dragging a second time (2026-11-22).
        if (said.startsWith('Fetching ')) said = `${shorten(what, 28)} ready to drag`;
        carryWanted.delete(what);
      } else if (p.done === true) {
        carryGoing.delete(p.id);
        if (p.error) said = what === '' ? (CARRY_WHY[p.error] ?? CARRY_WHY['failed']!) : `${shorten(what, 28)}: ${CARRY_WHY[p.error] ?? CARRY_WHY['failed']!}`;
      }
      draw();
      return;
    }
    // The file is not in the download folder any more: it was moved, renamed or deleted since it landed. The
    // line says so and stops offering the drag, rather than leaving a hand reaching for nothing.
    // The drag this pane started has ended, wherever it ended.
    if (p.dragDone === true) {
      handingOut = false;
      dropMark(false);
      return;
    }
    if (p.dragGone === true) {
      const b = bringing.get(p.id);
      if (b) b.canDrag = false;
      said = `${shorten(b?.landed === '' || b?.landed === undefined ? (b?.name ?? 'That file') : b.landed, 28)}: no longer there`;
      draw(); // the list is drawn again from what is already known: the row stops offering the drag with it

      return;
    }
    // A page that says only "this one can be dragged" belongs to a transfer that may already have ended, so it
    // is taken before the pages of a listing are, and it draws.
    if (p.draggable === true) {
      const b = bringing.get(p.id);
      if (b) {
        b.canDrag = true;
        draw();
        return;
      }
    }
    if (typeof p.noTrash === 'boolean') {
      noTrashHere = p.noTrash;
      if (goingToTrash) draw(); // a question already on screen re-words itself the moment the box answers
      return;
    }
    if (typeof p.unqueued === 'number') {
      said = p.unqueued === 0 ? '' : `${p.unqueued} cancelled`;
      draw();
      return;
    }
    // A transfer main began itself, out of that queue: it gets its own line from the moment it is named, so
    // nothing is moving without something on screen saying so.
    if (typeof p.alsoSending === 'string') {
      const already = bringing.get(p.id);
      if (already) already.name = p.alsoSending; // the file a person chose first: its line gets the real name
      else bringing.set(p.id, { name: p.alsoSending, from: where || asked, way: 'out', got: 0, of: 0, began: performance.now(), at: performance.now(), rate: 0, landed: '', mark: '', markWhy: '', renamed: '', replaced: false, asking: '', tookUpAt: 0, ended: '', canDrag: false });
      draw();
      return;
    }
    if (hashing && typeof p.hash === 'string' && p.hash !== '') {
      hashing.hash = p.hash;
      draw();
      return;
    }
    if (hashing && hashing.hash === '' && p.done && p.error) {
      hashing.fault = WHY[p.error] ?? 'The box could not give a hash for it';
      draw();
      return;
    }
    // A new name, or a new folder: the one ask whose answer this panel is waiting for, found by its own
    // number so nothing else that carries a thing's attributes can be mistaken for it.
    if (naming && naming.id !== 0 && p.id === naming.id) {
      const n = naming;
      if (p.attrs) {
        const made = p.attrs.name.split('/').pop() ?? '';
        sayNext = n.mode === 'rename' ? `${shorten(n.was, 24)} is now called ${shorten(made, 24)}` : `${shorten(made, 24)} made`;
        naming = null;
        standNext = made;
        open(where || asked); // the folder is listed again, so the row shows what it is called now
        draw();
        return;
      }
      if (p.error) {
        n.busy = false;
        n.said = NAME_WHY[p.error] ?? NAME_WHY['failed']!;
        draw();
        return;
      }
      if (p.done) {
        // An answer that said nothing at all: the panel stays open rather than closing on a silence.
        n.busy = false;
        n.said = NAME_WHY['failed']!;
        draw();
        return;
      }
    }
    // The trash: what a delete, a restore or an emptying did, and what is in it now.
    if (p.trash !== undefined || p.trashed !== undefined || p.emptied !== undefined || (bin.busy && p.done)) {
      // A line main wrote for the status row. Only main knows how far a folder download has got.
      if (typeof p.note === 'string' && p.note !== '') {
        said = p.note;
        draw();
      }
      if (p.trash !== undefined) {
        bin.rows = p.trash;
        bin.where = p.where ?? bin.where;
        // A list shorter than the trash really is, and a trash anyone on the box can read, are both things
        // he can only learn here. Neither stops the listing and neither is left unsaid.
        const short = (p.stuck ?? 0) > 0 ? `${p.stuck} could not be read${p.detail === undefined || p.detail === '' ? '' : `: ${shorten(p.detail, 90)}`}` : '';
        const openly = p.openToOthers === true ? 'Trash readable by other accounts' : '';
        // What the trash is goes in its own place, beside what was just done to it, and every listing writes
        // it afresh. It used to share the one line: an emptying lists the trash again the moment it is done,
        // and on a trash others can read that listing wrote over what the emptying could not remove, the one
        // message the emptying exists to deliver (found 2026-12-22, by the Windows lab box, whose folders
        // read as open to everyone).
        bin.state = [short, openly].filter((x) => x !== '').join(', ');
      }
      if (p.trashed) {
        const t = p.trashed;
        if (batch) batch.done += 1;
        // A delete that could not go to a trash is said as what it was: gone, not filed away. Saying "in
        // the trash" over a disk with no trash would be the window telling him something it knows is not so.
        const gone = p.forever === true;
        bin.said = batch
          ? gone
            ? `${batch.done} of ${batch.want} deleted forever`
            : `${batch.done} of ${batch.want} in the trash`
          : p.id === askingTrash
            ? bin.said
            : `${shorten(t.from.split('/').pop() ?? t.name, 30)} ${bin.open ? 'is back where it was' : gone ? 'is deleted forever' : 'is in the trash'}`;
        if (bin.open) bin.rows = bin.rows.filter((x) => x.name !== t.name);
        else open(where || asked); // the folder it left is listed again, so the row goes
      }
      if (typeof p.emptied === 'number' || typeof p.freed === 'number') {
        const n = p.emptied ?? 0;
        // What it could not remove is said beside what it did, always, even on the quiet pass that runs on
        // connecting: a thing that is past its days and cannot go will be met again on every pass, and
        // saying nothing is how a trash fills for good. It is the one part of the quiet pass that speaks.
        const stuck = p.stuck ?? 0;
        const refused = `${stuck} could not be removed${p.detail === undefined || p.detail === '' ? '' : `: ${shorten(p.detail, 90)}`}`;
        // The line says what happened and stops. It never reports an emptying nobody asked for and never
        // contradicts itself: a pass that removed nothing and was refused something says only the refusal,
        // never that nothing was old enough beside it.
        if (quietly) {
          if (stuck > 0) bin.said = `${stuck} in trash not removed`;
        } else {
          bin.said =
            n > 0 ? `${n} emptied, ${size(p.freed ?? 0)} freed${stuck === 0 ? '' : `, ${refused}`}`
            : stuck > 0 ? refused
            : `Nothing is older than ${TRASH_DAYS} days`;
        }
        if (bin.open) openTrash(bin.said);
      }
      if (p.done) {
        if (batch) {
          if (p.error) batch.failed += 1;
          // The strip stays busy until every one of them has been answered for, and what is said at the end
          // is the count, not whichever of them the box happened to answer last. One that could not go is
          // said in the same line: a delete that half happened and says nothing is the worst of both.
          const over = batch.done + batch.failed >= batch.want;
          bin.busy = !over;
          if (over) {
            bin.said = batch.failed === 0 ? '' : `${batch.failed} not deleted: ${TRASH_WHY[p.error ?? 'failed'] ?? TRASH_WHY['failed']!}`;
            batch = null;
          }
        } else {
          bin.busy = false;
          if (p.error && !quietly) bin.said = TRASH_WHY[p.error] ?? TRASH_WHY['failed']!;
        }
        quietly = false;
      }
      draw();
      return;
    }
    const down = bringing.get(p.id);
    if (down) {
      if (typeof p.of === 'number' && p.of > 0) down.of = p.of;
      if (typeof p.got === 'number') {
        // The speed is of the last stretch, not of the whole download, so a link that slows is seen slowing.
        const now = performance.now();
        if (now > down.at) down.rate = ((p.got - down.got) * 1000) / (now - down.at);
        down.got = p.got;
        down.at = now;
      }
      // Where it landed is said on its own page, a moment before the one that says the ask is finished: what
      // each page carries is kept, and the end is written from all of it together.
      if (typeof p.landed === 'string') down.landed = p.landed;
      // Main has said this one is on the PC and may be dragged out. The window keeps the number of the ask and
      // nothing else: where the file is on this PC is main's knowledge and never this view's (plan B2.7).
      if (p.draggable === true) down.canDrag = true;
      if (typeof p.mark === 'string') down.mark = p.mark;
      if (typeof p.markWhy === 'string') down.markWhy = p.markWhy;
      if (typeof p.renamed === 'string') down.renamed = p.renamed;
      if (p.replaced === true) down.replaced = true;
      if (typeof p.asking === 'string') down.asking = p.asking;
      if (typeof p.resumedAt === 'number' && p.resumedAt > 0) down.tookUpAt = p.resumedAt;
      if (p.done) {
        down.asking = '';
        const words = down.way === 'in' ? DOWNLOAD_WHY : SEND_WHY;
        // A failure the app wrote down carries the id of its line, and the row says it: he can read a fault
        // out of the pane and find that one failure in the log without going looking for it.
        const named = p.fault === undefined || p.fault === '' ? '' : ` (fault ${p.fault})`;
        // What went wrong in the words of whatever said so, after Berth's own: a row that can only say "it
        // could not be done" leaves him with nothing to go on. It is text and nothing else, as everything a
        // box writes is.
        const because = p.detail === undefined || p.detail === '' ? '' : `: ${shorten(p.detail, 90)}`;
        down.ended = p.error
          ? `${words[p.error] ?? words['failed']!}${because}${named}`
          : down.folder
            ? p.note === undefined || p.note === '' ? 'That folder is in your download folder' : p.note
            : down.landed === ''
            ? 'It was stopped'
            : down.way === 'in'
              ? `${down.landed} is in the download folder${down.tookUpAt > 0 ? ', taken up where it broke' : ''}, ${MARK[down.mark] ?? 'it was not checked'}${down.markWhy === '' ? '' : ` (${down.markWhy})`}${down.renamed === '' ? '' : ` (renamed: ${down.renamed})`}`
              : `${down.landed} is on the box${down.replaced ? ', over the file that was there' : ''}${down.tookUpAt > 0 ? ', taken up where it broke' : ''}, ${SENT_MARK[down.mark] ?? 'but it was not checked'}${down.markWhy === '' ? '' : ` (${down.markWhy})`}`;
        down.at = performance.now();
        // Nothing fails silently (his rule, 2026-11-15). The strip no longer keeps a finished transfer, so
        // a failure is said once on the status row instead of sitting under the list as a card. A transfer
        // that went through says nothing at all: the file is in the folder he chose and the row shows it.
        // The one exception is a name that could not be kept, because then the file he will go looking for
        // is not under the name he pressed.
        // A failure, and a transfer he stopped: both are said once, because the line that used to carry
        // them is gone the moment the transfer is over.
        // His own Keep is the answer he chose, so it is not reported back to him.
        if (p.error === 'kept') said = '';
        else if (p.error || down.landed === '') said = down.ended;
        else if (down.renamed !== '') said = `Saved as ${shorten(down.landed, 28)}: ${down.renamed}`;
        // A file that has landed on the box is a file in this folder, so the folder is listed again and
        // the list stands on it. Nothing here ever did that: what refreshed the pane after a send was the
        // listing a finished command asks for, and until this morning a shell redrawing its prompt counted
        // as a finished command, so it happened constantly and hid this. His: "why after uploading a file
        // to open path/folder it doesnt refresh on its own anymore? i had to refresh 5 to see it".
        if (!p.error && down.way === 'out' && down.landed !== '') {
          // Once, when the sending is over, and not once a file: a send of sixty files would otherwise ask
          // the box for the folder sixty times, and the pane would spend the whole send listing.
          standNext = down.renamed !== '' ? down.renamed : down.landed;
          if (afterSends !== null) clearTimeout(afterSends);
          afterSends = setTimeout(() => {
            afterSends = null;
            const stillMoving = [...bringing.values()].some((b) => b.ended === '' && b.way === 'out');
            if (!stillMoving && waitingToSend === 0) listAgain();
          }, 400);
        }
      }
      draw();
      return;
    }
    if (p.id !== asking) return; // a page of a listing already left behind
    if (typeof p.where === 'string' && p.where !== where) {
      where = p.where;
      // Main is told where this tab is standing, so a tab that comes back on the next start comes back in
      // the folder he left it in rather than at the box's own starting folder (his, 2026-11-22). It is one
      // path, the box's own name for it, and it is already main's: main did the listing.
      port.folder(where);
    }
    // The box has said where this tab is, so the one thing Berth does on a box without being asked can
    // happen now rather than against a name that is not a path.
    if (where !== '' && emptyWhenKnown) {
      emptyWhenKnown = false;
      emptyOldTrash();
    }
    // A quiet listing is gathered aside and only swapped in if the folder is not what is already drawn.
    if (coming !== null) {
      if (p.space) comingSpace = p.space;
      if (p.rows && p.rows.length > 0) coming = coming.concat(p.rows);
      if (p.error) comingWhy = `${WHY[p.error] ?? WHY['failed']!}${p.fault === undefined || p.fault === '' ? '' : ` (fault ${p.fault})`}`;
      if (!p.done) return;
      const fresh = coming;
      coming = null;
      busy = false;
      sort(fresh);
      const same =
        comingWhy === '' &&
        why === '' &&
        fresh.length === rows.length &&
        fresh.every((r, i) => {
          const was = rows[i];
          return (
            was !== undefined &&
            r.name === was.name &&
            r.kind === was.kind &&
            r.size === was.size &&
            r.mtime === was.mtime &&
            r.mode === was.mode
          );
        });
      if (owedAgain) {
        owedAgain = false;
        setTimeout(() => listAgain(true), 0);
      }
      let show = !same;
      if (standNext !== '') {
        const want = standNext;
        standNext = '';
        if (fresh.some((x) => x.name === want)) {
          standing = want;
          show = true;
        }
      }
      if (sayNext !== '') {
        said = sayNext;
        sayNext = '';
        show = true;
      }
      noticeArrivals(fresh);
      if (!show) return; // the folder is what he is looking at: his scroll, his row and his reading are left alone
      rows = fresh;
      if (comingSpace) space = comingSpace;
      why = comingWhy;
      draw();
      return;
    }
    if (p.space) space = p.space;
    if (p.rows && p.rows.length > 0) {
      rows = rows.concat(p.rows);
      sort(rows);
    }
    if (p.error) why = `${WHY[p.error] ?? WHY['failed']!}${p.fault === undefined || p.fault === '' ? '' : ` (fault ${p.fault})`}`;
    if (p.done) {
      busy = false;
      noticeArrivals(rows);
      // A command finished while this listing was on its way, so what just arrived is from before it: the
      // folder is asked for again, once, now that there is nothing in flight to cancel.
      if (owedAgain) {
        owedAgain = false;
        setTimeout(listAgain, 0);
      }
      // Whatever was just renamed or just made is what the list stands on, if it is in this listing at all.
      if (standNext !== '') {
        const want = standNext;
        standNext = '';
        if (rows.some((x) => x.name === want)) standing = want;
      }
      if (sayNext !== '') {
        said = sayNext;
        sayNext = '';
      }
    }
    if (p.error && WORTH_ANOTHER_TRY.has(p.error) && rows.length === 0 && tried < TRIES) {
      tried++;
      why = `${why}. Trying again (${tried} of ${TRIES})`;
      const folder = asked;
      trying = setTimeout(() => {
        trying = null;
        if (asked === folder) open(folder, tried);
      }, 1200);
    }
    draw();
  });

  // Folders first, then files, each by name as a person reads them: 10 after 9, and case ignored.
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  // How the list is ordered, and what of it is shown. Folders always come before files, whichever column the
  // order is by: a folder is a place to go and a file is a thing to act on, and mixing them by size would put
  // a place to go in the middle of a list of things. The order is this tab's own and lasts as long as the tab.
  type By = 'name' | 'size' | 'changed' | 'owner';
  let by: By = 'name';
  let down = false; // the biggest, the newest, or Z first
  const sort = (r: FileRow[]) => {
    r.sort((a, b) => {
      const af = a.kind === 'folder' ? 0 : 1;
      const bf = b.kind === 'folder' ? 0 : 1;
      if (af !== bf) return af - bf;
      // Within folders there is nothing to compare but the name: a folder's size is not its contents' size and
      // saying it is would be a number that means nothing.
      // Both sides are folders by now, or neither is: the rule above has already separated them. It is
      // written as both rather than one, because a comparison that reads one side only answers differently
      // depending on which side it is given, and a comparator that does that puts a list in no order at all.
      const bothFolders = a.kind === 'folder' && b.kind === 'folder';
      // Ordered by owner, the folders are ordered by owner too: an owner is a thing a folder has, unlike a
      // size, so there is nothing here to hold them apart by.
      const same = by === 'owner' ? collator.compare(ownerOf(a), ownerOf(b)) : by === 'name' || bothFolders ? collator.compare(a.name, b.name) : by === 'size' ? a.size - b.size : a.mtime - b.mtime;
      // A tie is broken by name, always, so the same folder comes out in the same order every time it is read.
      return (down ? -same : same) || collator.compare(a.name, b.name);
    });
  };

  // What is typed into the filter. It hides rows and nothing else: the folder is still the whole folder, the
  // counts below say what is hidden, and moving to another folder clears it.
  let only = '';
  const shown = (r: FileRow[]): FileRow[] => {
    const want = only.trim().toLowerCase();
    if (want === '') return r;
    return r.filter((x) => x.name === '..' || x.name.toLowerCase().includes(want));
  };

  // Every size is said in the unit that size asks for: bytes, then KB, then MB, then GB, as the app this
  // replaces writes them and as he asked for them (2026-11-22: "use logical like fkin mobaxterm whn
  // sometimes huge it uses MB for +1mb or it uses 1gb after 1000mb"). This column has been three things:
  // one unit taken from the biggest file in the folder, which put fifty small files at "<0.1" beside one
  // big one; one unit taken from the middle row, which made the same folder read in bytes here and in
  // kilobytes there; and then kilobytes always, which is what he was looking at when he wrote the line
  // above: a 133 MB file reading 136057. The head no longer carries a unit, because the rows carry their
  // own.
  //
  // 1024 and not 1000, which is both MobaXterm's own count and the decision taken with him on 2026-11-15:
  // a file reads the same here as it does in Explorer after he downloads it.
  const inUnit = (n: number): string => (n <= 0 ? '0' : size(n));

  const draw = () => {
    // What the columns need is read once the rows just drawn have been laid out: a size or a date is what
    // decides how wide its column is.
    requestAnimationFrame(tellNeed);
    const here = where || asked;
    // Whether the rows themselves hold the keyboard, and not merely something inside the list: the heads of
    // the columns live in the list now, so asking the list would count a press on a head as the rows having
    // the focus, and the redraw that press causes would then take the keyboard off whatever it was really
    // on and put it on a row.
    const hadFocus = document.activeElement instanceof HTMLElement && document.activeElement.closest('#fb-list .fb-row') !== null;
    // The steps. Read end to end they spell the path, which is what this bar has always said.
    //
    // A long path folds in the middle rather than being cut: the first step, one button standing for the
    // folders in between, and the last few. The end says which folder this is and the start says which disk
    // it is on, and the middle is a press away instead of being three dots that say nothing. Nothing is
    // ever cut off the folder he is actually in.
    drawSteps(here);
    el.path.title = here;
    // Where this tab has been, in numbers, for the window's own tests to read: a probe that judged the
    // history from the buttons alone would be judging the buttons.
    // Whether the trash is what is on screen, in a word the window's own tests can read: the trash draws
    // its rows into the same list, so a probe reading rows alone cannot tell the two apart.
    at.dataset['bin'] = bin.open ? 'yes' : 'no';
    at.dataset['been'] = String(been.length);
    at.dataset['beenAt'] = String(wasAt);
    at.dataset['recentOpen'] = recentOpen ? 'yes' : 'no';
    // The two ways through the folders this tab has been in. A way that leads nowhere is dim rather than
    // gone: a button that comes and goes under the hand is a button that is pressed by accident.

    // The caret opens where this tab has been and, above it, the folders pinned on this box, so one press
    // is enough to reach it whichever of the two he is after. It is one panel and not two: both answer the
    // same question, which is where can I go from here.
    // Neither the caret nor the pin means anything while the trash is on screen: the trash is not a folder
    // to pin, and there is no path in the bar to type over.
    // Off only while the trash is on screen. It was also off in any tab that had been in one folder with
    // nothing pinned on its box, which is every tab that has just opened: the caret did nothing under his
    // hand there, and since it is also the way to type a path, a fresh tab could not be given one at all
    // (his, 2026-12-21: "click it not working in this specific tab").
    recentBtn.disabled = bin.open;
    recentBtn.dataset['on'] = recentOpen ? 'yes' : 'no';
    // Whether this folder is pinned, on the button that pins it.
    const isPinned = pinned.includes(here);
    pinBtn.disabled = bin.open || here === '';
    pinBtn.dataset['on'] = isPinned ? 'yes' : 'no';
    pinBtn.title = here === '' ? 'Pin this folder on this box' : isPinned ? `${here} is pinned on this box: press to take it off` : `Pin ${here} on this box`;
    pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    at.dataset['pinned'] = String(pinned.length);
    recentAt.replaceChildren();
    if (recentOpen) {
      // A plain list of the paths he has used, newest first, under the field with the path in it. That is
      // what his reference drops and it is all it drops: no headings, no row for where he is standing, no
      // row for clearing the list. Berth had three headings and a row that was not a path, which is a panel
      // of its own invention sitting where a list belongs.
      //
      // Pinned folders and the folders this tab has been in are one list here, because both answer the one
      // question the caret asks, which is where can I go. Each path once, nearest first.
      const seen = new Set<string>();
      const paths: string[] = [];
      const add = (path: string): void => {
        if (path === '' || seen.has(path)) return;
        seen.add(path);
        paths.push(path);
      };
      // The pinned ones are all of them, this folder included if he has pinned it: a pin is a decision and
      // seeing it on the list is how he knows it took.
      for (const path of pinned) add(path);
      // Where he is standing is not somewhere to go, so the trail does not offer it. The old panel drew it
      // as a row that could not be pressed, which is a row that says nothing.
      seen.add(where || asked);
      // Behind him nearest first, then ahead of him, which is the order the presses are in.
      for (let i = wasAt - 1; i >= 0; i--) add(been[i]!);
      for (let i = wasAt + 1; i < been.length; i++) add(been[i]!);
      // Then where every other tab on this box has been, newest first: one history for the box, as his
      // reference keeps one, so a tab that has only just opened still has somewhere to offer.
      for (const path of boxBeen) add(path);
      for (const path of paths.slice(0, MOST_SHOWN)) {
        const b = document.createElement('button');
        b.className = 'fb-recent-one';
        b.type = 'button';
        b.dataset['path'] = path;
        b.dataset['way'] = pinned.includes(path) ? 'pinned' : 'been';
        const words = document.createElement('span');
        words.className = 'fb-recent-words';
        words.textContent = path;
        b.title = path;
        b.append(words);
        // The press lands on mousedown, not on click: the field above has the focus and its own blur would
        // otherwise close the list out from under the hand before the click was raised.
        b.addEventListener('mousedown', (e: MouseEvent) => {
          if (e.button !== 0) return;
          e.preventDefault();
          recentOpen = false;
          typing = false;
          goTo(path);
        });
        recentAt.append(b);
      }
    }
    // Which column the list is ordered by, and which way: said on the buttons themselves, in words a reader
    // hears as well as in their look, because a button that is "on" only by its colour says nothing aloud.
    for (const { what, btn, label } of byBtns) {
      if (what === 'size') label.textContent = 'Size'; // the unit is on each row now, not on the head
      const on = by === what && !bin.open;
      btn.dataset['on'] = on ? 'yes' : 'no';
      btn.dataset['down'] = on && down ? 'yes' : 'no';
      btn.setAttribute('aria-pressed', String(on));
      const which = what === 'name' || what === 'owner' ? (down ? 'Z to A' : 'A to Z') : what === 'size' ? (down ? 'biggest first' : 'smallest first') : down ? 'newest first' : 'oldest first';
      btn.title = on ? `Ordered by ${what}, ${which}. Press to turn it around` : `Order by ${what}`;
      btn.setAttribute('aria-label', btn.title);
    }
    if (bin.open) shutFind();
    findField.disabled = bin.open;
    clearFind.disabled = bin.open || only === '';

    // Everything but the head is replaced, and the head itself is left where it is, never taken out and put
    // back: removing a focused element blurs it to the body, and the head holds the buttons that order the
    // list, so a redraw caused by pressing one would take the focus off the very thing just pressed.
    if (head.parentNode !== sheet) sheet.replaceChildren(head);
    else {
      while (head.previousSibling) head.previousSibling.remove();
      while (head.nextSibling) head.nextSibling.remove();
    }
    if (bin.open) {
      drawTrash();
      drawFoot();
      return;
    }
    // Where a list has nothing to show, what it says stands in the middle of the list, with a glyph: it is
    // about the whole of the folder, so it belongs where the folder would be. It used to sit in the top
    // left corner of the sheet, where a person reading the list is not looking (his, 2026-11-21: "the text
    // hidden at top corner left").
    const saysInstead = (id: string, kind: string, words: string, tone: string): void => {
      const none = document.createElement('div');
      none.className = `fb-why fb-none ${tone}`;
      none.id = id;
      none.append(glyph(kind));
      const line = document.createElement('span');
      line.textContent = words;
      none.append(line);
      sheet.append(none);
    };
    if (why !== '') {
      saysInstead('fb-why', 'fix', why, '');
    } else if (rows.length === 0) {
      saysInstead('fb-empty', busy ? 'refresh' : 'folder', busy ? 'Reading the folder' : 'This folder is empty', 'quiet');
    } else if (shown(rows).length === 0) {
      // The folder has things in it and the filter hides all of them. That is said, with a way back in one
      // press, rather than a list that looks like an empty folder (NOTHING fails silently).
      saysInstead('fb-none-match', 'find', `Nothing here is called "${shorten(only.trim(), 24)}": ${rows.length} ${rows.length === 1 ? 'thing is' : 'things are'} hidden by the filter`, 'quiet');
    } else {
      const frag = document.createDocumentFragment();
      // One row above, when there is one: the window's own way up, rather than a "..' among the files.
      const up = parent(here);
      if (up !== '') {
        frag.append(row({ name: '..', kind: 'folder', size: 0, mode: 0, mtime: 0 }, () => goTo(up), 'fb-up'));
      }
      for (const r of shown(rows)) {
        // A folder is gone into; a file is opened in the viewer, read-only. Anything else is neither, and is
        // shown with what it is rather than opened at all (plan B4.1).
        const enter = r.kind === 'folder' ? () => goTo(join(here, r.name)) : r.kind === 'file' ? () => openFile(join(here, r.name), r.name, r.size) : undefined;
        frag.append(row(r, enter));
      }
      sheet.append(frag);
    }

    // Where the keyboard stands is settled from the rows that are really on screen, and from nothing else.
    // Working it out twice, once here and once from the list the rows came from, is how the two come to
    // disagree: pages keep arriving and the sort moves rows about, and a list with no tab stop in it cannot be
    // reached by Tab at all. A name that has gone falls back to the first row.
    const drawn = [...el.list.querySelectorAll<HTMLElement>('.fb-row')];
    if (!drawn.some((e) => e.dataset['name'] === standing)) standing = drawn[0]?.dataset['name'] ?? '';
    // This pass settles the tab stop and nothing else. It used to write aria-selected from it as well, and
    // wrote over what was chosen: when one row was all there was, where the keyboard stands and what is chosen
    // were the same thing, and they stopped being the same the moment several became possible. Three rows
    // chosen, three counted in the foot, and one announced, and that one wherever the keyboard happened to be.
    // Where the keyboard stands is carried by the tab stop and by focus, which is what they are for.
    for (const e of drawn) e.tabIndex = e.dataset['name'] === standing ? 0 : -1;
    if (hadFocus) drawn.find((e) => e.tabIndex === 0)?.focus();

    drawFoot();
  };

  // What has been deleted on this disk, newest first, each with where it came from and when, and a way to put
  // it back. It is drawn in the list's own place, because it is the same list seen from the other side.
  const drawTrash = () => {
    const head = document.createElement('div');
    head.className = 'fb-why quiet';
    head.id = 'fb-bin-head';
    head.textContent = bin.busy && bin.rows.length === 0 ? 'Reading the trash' : bin.rows.length === 0 ? 'Nothing has been deleted on this disk' : `Deleted on this disk, newest first`;
    sheet.append(head);
    if (bin.rows.length > 0) {
      const empty = document.createElement('button');
      empty.className = 'fb-bin-empty';
      empty.id = 'fb-bin-empty';
      empty.type = 'button';
      empty.append(glyph('bin'));
      const word = document.createElement('span');
      word.textContent = `Empty what is older than ${TRASH_DAYS} days`;
      empty.append(word);
      empty.addEventListener('click', () => emptyTrash());
      sheet.append(empty);
    }
    for (const t of bin.rows) {
      const row = document.createElement('div');
      row.className = `fb-row fb-${t.kind}`;
      row.dataset['name'] = t.name;
      row.append(glyph(t.kind));
      const words = document.createElement('span');
      words.className = 'fb-name';
      words.textContent = t.from;
      words.title = t.from;
      const when = document.createElement('span');
      when.className = 'fb-size';
      when.textContent = `${t.kind === 'folder' ? '' : size(t.size) + ', '}${howLongAgo(t.when)}`;
      const back = document.createElement('button');
      back.className = 'fb-get fb-back';
      back.type = 'button';
      back.title = 'Put this back where it was';
      back.setAttribute('aria-label', `Put ${t.from} back`);
      back.tabIndex = -1;
      back.append(glyph('back'));
      back.addEventListener('click', () => putBack(t.name));
      row.append(words, when, back);
      sheet.append(row);
    }
  };

  // The foot and the strip under the list, drawn the same whether the list or the trash is on screen.
  const drawFoot = () => {
    el.foot.replaceChildren();
    const bits: string[] = bin.open
      ? [`${bin.rows.length} in the trash${bin.busy ? ', reading' : ''}`, ...[bin.said, bin.state].filter((x) => x !== '')]
      : [
          `${rows.length} ${rows.length === 1 ? 'item' : 'items'}${busy ? ', reading' : ''}`,
          ...(chosen.size === 0 ? [] : [`${chosen.size} chosen${chosenBytes() > 0 ? `, ${size(chosenBytes())}` : ''}`]),
          ...(only.trim() === '' || rows.length === 0 ? [] : [`${rows.length - shown(rows).length} hidden by the filter`]),
        ];
    if (!bin.open && bin.said !== '') bits.push(bin.said);
    if (space && !bin.open) bits.push(`${size(space.free)} free of ${size(space.total)}`);
    if (said !== '' && !bin.open) bits.push(said);
    // What is being brought over or sent, one line each: how far it has got, how fast, and how long is left.
    // A finished one says where it went and whether it could be checked, and stays until the next move. These
    // go under the counts and may take two lines, because what they say is a sentence and a sentence that is
    // cut off at the edge of the pane is a sentence nobody can read.
    for (const [i, b] of bits.entries()) {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'fb-sep';
        el.foot.append(sep);
      }
      const part = document.createElement('span');
      part.textContent = b;
      el.foot.append(part);
    }
    // Everything moving is drawn afresh, and the naming panel is left where it is. Taking it out of the page
    // blurs the field inside it, so a person typing a name would lose the focus whenever anything arrived
    // from the box, and the next letter they typed would go nowhere. Its own words are brought up to date
    // below instead of it being built again.
    for (const child of [...el.moving.children]) child.remove();
    // Nothing is being asked: the middle is empty and off the page. It is put back below, by whichever of
    // the two questions is open.
    if (!goingToTrash && !naming) nothingAsked();
    // Deleting asks first, and names what would go. It is asked in the pane rather than on the shell because
    // it is about this tab's own box and folder, and because the answer is one press either way
    // (BUILD-RULES 2.20). Keeping it has the focus, so Enter and Escape both keep it.
    if (goingToTrash) {
      const ask = document.createElement('div');
      ask.className = 'ask fb-ask';
      ask.id = 'fb-ask-delete';
      const head = document.createElement('div');
      head.className = 'ask-head fb-ask-head';
      head.append(glyph('bin'));
      const many = goingToTrash.names.length;
      const headWord = document.createElement('span');
      // Forever where a trash is impossible, and the question says so in its own words rather than offering
      // a delete that reads like every other one (his, 2026-11-22: "make Berth delete forever and the dialog
      // says Delete forever"). What makes it forever is the disk, not the press, so it is known before he is
      // asked and the whole question changes with it.
      headWord.textContent = noTrashHere
        ? many === 1
          ? `Delete ${shorten(goingToTrash.names[0]!, 26)} forever?`
          : `Delete ${many} things forever?`
        : many === 1
          ? `Delete ${shorten(goingToTrash.names[0]!, 26)}?`
          : `Delete ${many} things?`;
      head.append(headWord);
      const said = document.createElement('div');
      said.className = 'ask-note fb-ask-said';
      said.id = 'fb-ask-said';
      // What goes is named, every time. With several, they are named too: a count alone is not something a
      // person can check, and a delete is the one act here that must never take something he did not mean.
      const folders = goingToTrash.folders;
      const bytes = goingToTrash.bytes;
      // One line, and only for what cannot be seen by looking: where they land and for how long. What they
      // are, how many and how big is in the rows under it, where a person can check it (his, 2026-11-21:
      // "the dialogs are telling stories").
      said.textContent = noTrashHere
        ? `This disk can hold no trash, so ${many === 1 ? 'it is removed outright and cannot be brought back' : 'they are removed outright and cannot be brought back'}`
        : `To this disk\u2019s trash, kept 7 days: ${many === 1 ? 'it can be brought back' : 'they can be brought back'}`;
      // The things themselves, named one by one with what they weigh, because a count is not something a
      // person can check and a delete is the one act here that must never take what he did not mean.
      let namesAt: HTMLElement | null = null;
      {
        const rows = document.createElement('div');
        rows.className = `ask-rows fb-ask-names${many > 3 ? ' ask-many' : ''}`;
        rows.id = 'fb-ask-names';
        const SHOWN = 8;
        for (const it of goingToTrash.each.slice(0, SHOWN)) {
          const one = document.createElement('div');
          one.className = 'ask-row fb-ask-name';
          one.append(glyph(it.folder ? 'folder' : 'file'));
          const what = document.createElement('span');
          what.className = 'ask-what';
          what.textContent = shorten(it.name, 34);
          what.title = it.name;
          one.append(what);
          if (many > 1) {
            const aside = document.createElement('span');
            aside.className = 'ask-aside';
            aside.textContent = it.folder ? 'folder, whole' : size(it.bytes);
            one.append(aside);
          }
          rows.append(one);
        }
        if (many > SHOWN) {
          const rest = document.createElement('div');
          rest.className = 'ask-row fb-ask-name fb-ask-rest';
          const word = document.createElement('span');
          word.className = 'ask-what';
          word.textContent = `and ${many - SHOWN} more`;
          rest.append(word);
          rows.append(rest);
        }
        // What it weighs. For one thing it sits on that thing's own row; for several it is the last row,
        // where a total belongs.
        const weight = `${size(bytes)}${folders > 0 ? `, ${folders} of them ${folders === 1 ? 'a folder' : 'folders'}` : ''}`;
        if (many === 1) {
          const aside = document.createElement('span');
          aside.className = 'ask-aside';
          aside.textContent = goingToTrash.each[0]?.folder === true ? 'folder, whole' : weight;
          rows.firstElementChild?.append(aside);
        } else {
          const total = document.createElement('div');
          total.className = 'ask-row';
          const word = document.createElement('span');
          word.className = 'ask-aside';
          word.textContent = `${many} things, ${weight}`;
          total.append(word);
          rows.append(total);
        }
        namesAt = rows;
      }
      const acts = document.createElement('div');
      acts.className = 'ask-acts fb-ask-acts';
      const keep = document.createElement('button');
      keep.className = 'btn btn-plain fb-ask-keep';
      keep.id = 'fb-ask-keep';
      keep.type = 'button';
      keep.append(glyph('close'));
      const keepWord = document.createElement('span');
      keepWord.textContent = many === 1 ? 'Keep it' : 'Keep them';
      keep.append(keepWord);
      keep.addEventListener('click', () => {
        goingToTrash = null;
        draw();
      });
      const go = document.createElement('button');
      go.className = 'btn btn-danger fb-ask-go';
      go.id = 'fb-ask-go';
      go.type = 'button';
      go.append(glyph('bin'));
      const goWord = document.createElement('span');
      goWord.textContent = noTrashHere ? (many === 1 ? 'Delete forever' : `Delete ${many} forever`) : many === 1 ? 'Delete it' : `Delete ${many}`;
      go.append(goWord);
      go.addEventListener('click', () => reallyDelete());
      acts.append(keep, go);
      ask.append(head, said, ...(namesAt ? [namesAt] : []), acts);
      askInTheMiddle(ask);
      // The press that opens this is Del, with the rows already chosen: the intent is given before the
      // question is asked, so Enter answers it and Escape keeps them, which is what Windows itself does for
      // a file going to the trash (2026-11-21, his: "I expect one Enter, but I have to click delete with my
      // mouse"). These go to the disk's own trash and can be brought back, which is why the answer that acts
      // may hold the focus here. Where a thing cannot be brought back (a box and its key, a window with live
      // sessions), the answer that keeps it still has the focus.
      setTimeout(() => (document.getElementById('fb-ask-go') as HTMLButtonElement | null)?.focus(), 0);
    }
    // Naming: one field and one press. The field has the focus and holds what the thing is called now, with
    // the part before any last dot picked out, because a rename is most often a change to the name and not to
    // what kind of file it is. Enter does it, Escape leaves it alone, and the field is kept as it was typed:
    // a panel that is redrawn under a person's hands must not take their letters back.
    if (naming) {
      const n = naming;
      const panel = namePanel ?? document.createElement('div');
      namePanel = panel;
      panel.className = 'ask fb-ask fb-naming';
      panel.id = 'fb-naming';
      const head = document.createElement('div');
      head.className = 'ask-head fb-ask-head';
      head.textContent = n.mode === 'rename' ? `Rename ${shorten(n.was, 26)}` : `New folder in ${shorten((where || asked).split('/').pop() || '/', 22)}`;
      // The field is made once for the panel and then kept, redraw after redraw. A field built afresh each
      // time is a field whose caret goes back to the end of the name whenever anything arrives from the box,
      // and a person typing in the middle of a name would lose their place without touching anything.
      const field = nameField ?? document.createElement('input');
      const fresh = nameField === null;
      nameField = field;
      field.type = 'text';
      field.className = 'fb-name-field';
      field.id = 'fb-name-field';
      if (fresh) field.value = n.name;
      field.spellcheck = false;
      field.autocomplete = 'off';
      field.disabled = n.busy;
      field.setAttribute('aria-label', n.mode === 'rename' ? 'The new name' : 'What the new folder is called');
      if (fresh) field.addEventListener('input', () => {
        n.name = field.value;
        if (n.said !== '') {
          n.said = '';
          const saidEl = document.getElementById('fb-name-said');
          if (saidEl) saidEl.textContent = '';
        }
      });
      if (fresh) field.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'Enter') {
          n.name = field.value;
          reallyName();
          ev.preventDefault();
        } else if (ev.key === 'Escape') {
          naming = null;
          draw();
          el.list.focus();
          ev.preventDefault();
        }
        ev.stopPropagation();
      });
      const saidLine = document.createElement('div');
      saidLine.className = 'ask-note fb-ask-said';
      saidLine.id = 'fb-name-said';
      saidLine.textContent = n.busy ? 'Asking the box' : n.said;
      const acts = document.createElement('div');
      acts.className = 'ask-acts fb-ask-acts';
      const drop = document.createElement('button');
      drop.className = 'btn btn-plain fb-ask-keep';
      drop.id = 'fb-name-drop';
      drop.type = 'button';
      drop.append(glyph('close'));
      const dropWord = document.createElement('span');
      dropWord.textContent = 'Leave it';
      drop.append(dropWord);
      drop.addEventListener('click', () => {
        naming = null;
        draw();
        el.list.focus();
      });
      const go = document.createElement('button');
      go.className = 'btn btn-go fb-ask-go fb-name-go';
      go.id = 'fb-name-go';
      go.type = 'button';
      go.disabled = n.busy;
      go.append(glyph(n.mode === 'rename' ? 'rename' : 'newfolder'));
      const goWord = document.createElement('span');
      goWord.textContent = n.mode === 'rename' ? 'Rename it' : 'Make it';
      go.append(goWord);
      go.addEventListener('click', () => reallyName());
      acts.append(drop, go);
      // The field is the one thing never taken out: everything around it is drawn afresh and put back in
      // order around it, head above and the rest below.
      for (const child of [...panel.children]) if (child !== field) child.remove();
      if (field.parentNode !== panel) panel.append(field);
      panel.prepend(head);
      panel.append(saidLine, acts);
      askInTheMiddle(panel);
      // The focus goes to the field once, when the panel appears, and the caret sits on the part of the name
      // a person is most likely to be changing. A redraw while they are typing must not move either.
      if (fresh) {
        setTimeout(() => {
          const f = document.getElementById('fb-name-field') as HTMLInputElement | null;
          if (!f) return;
          f.focus();
          const dot = n.mode === 'rename' ? n.was.lastIndexOf('.') : -1;
          if (dot > 0) f.setSelectionRange(0, dot);
          else f.select();
        }, 0);
      }
    } else {
      namePanel?.remove();
      namePanel = null;
      nameField = null;
    }
    // A hash a person asked for: what it is, a way to copy it, and a place to paste what it should be.
    if (hashing) {
      const h = document.createElement('div');
      h.className = 'fb-hash';
      h.id = 'fb-hash';
      const top = document.createElement('div');
      top.className = 'fb-hash-top';
      const what = document.createElement('span');
      what.className = 'fb-hash-what';
      what.textContent = `${hashing.which} of ${shorten(hashing.name, 24)}`;
      const shut = document.createElement('button');
      shut.className = 'fb-hash-shut';
      shut.id = 'fb-hash-shut';
      shut.type = 'button';
      shut.setAttribute('aria-label', 'Close this hash');
      shut.append(glyph('close'));
      shut.addEventListener('click', () => {
        hashing = null;
        draw();
      });
      top.append(what, shut);
      h.append(top);
      if (hashing.fault !== '') {
        const bad = document.createElement('div');
        bad.className = 'fb-hash-fault';
        bad.id = 'fb-hash-fault';
        bad.textContent = hashing.fault;
        h.append(bad);
      } else if (hashing.hash === '') {
        const wait = document.createElement('div');
        wait.className = 'fb-hash-wait quiet';
        wait.id = 'fb-hash-wait';
        wait.textContent = 'Asking the box';
        h.append(wait);
      } else {
        const row = document.createElement('div');
        row.className = 'fb-hash-row';
        const value = document.createElement('code');
        value.className = 'fb-hash-value';
        value.id = 'fb-hash-value';
        value.textContent = hashing.hash;
        const copy = document.createElement('button');
        copy.className = 'fb-hash-copy';
        copy.id = 'fb-hash-copy';
        copy.type = 'button';
        copy.title = 'Copy this hash';
        copy.setAttribute('aria-label', 'Copy this hash');
        copy.append(glyph('copy'));
        copy.addEventListener('click', () => {
          port.copy(hashing?.hash ?? '');
        });
        row.append(value, copy);
        const field = document.createElement('input');
        field.className = 'fb-hash-expected';
        field.id = 'fb-hash-expected';
        field.type = 'text';
        field.spellcheck = false;
        field.placeholder = 'Paste what it should be';
        field.setAttribute('aria-label', 'What this hash should be');
        field.value = hashing.expected;
        field.addEventListener('input', () => {
          if (!hashing) return;
          hashing.expected = field.value;
          draw();
          (document.getElementById('fb-hash-expected') as HTMLInputElement | null)?.focus();
        });
        const said = document.createElement('div');
        said.className = 'fb-hash-said';
        said.id = 'fb-hash-said';
        // The two are compared here, with case ignored and anything around them left out, because a hash
        // pasted from somewhere else arrives with a file name beside it as often as not.
        const want = (hashing.expected.match(/[0-9a-fA-F]{32,64}/) ?? [''])[0].toLowerCase();
        if (hashing.expected.trim() === '') said.textContent = '';
        else if (want === '') {
          said.textContent = 'That does not hold a hash';
          said.dataset['how'] = 'no';
        } else if (want === hashing.hash.toLowerCase()) {
          said.textContent = 'The same';
          said.dataset['how'] = 'yes';
        } else {
          said.textContent = 'Not the same';
          said.dataset['how'] = 'no';
        }
        h.append(row, field, said);
      }
      el.moving.append(h);
    }
    // What is still to come out of one choosing, as a count rather than a line each: a strip with sixty lines
    // in it says less than one line with a number on it. It has its own Stop, which drops what is waiting and
    // leaves what is already moving alone, because that has a Stop of its own. It is drawn above the lines
    // about transfers rather than below them, so that it keeps its place as those come and go: nothing moves
    // under a hand that is reaching for it (BUILD-RULES 2.4).
    if (waitingToSend > 0) {
      const one = document.createElement('div');
      one.className = 'fb-moving-one';
      one.id = 'fb-waiting';
      const words = document.createElement('span');
      words.textContent = `${waitingToSend} more ${waitingToSend === 1 ? 'file is' : 'files are'} waiting to be sent`;
      const stop = document.createElement('button');
      stop.className = 'fb-stop';
      stop.type = 'button';
      stop.id = 'fb-waiting-stop';
      stop.title = 'Do not send the rest';
      stop.setAttribute('aria-label', `Do not send the ${waitingToSend} files still waiting`);
      stop.append(glyph('close'));
      stop.addEventListener('click', () => {
        asker.ask({ do: 'unqueue', path: '' });
      });
      one.append(words, stop);
      el.moving.append(one);
    }
    // What is moving, in the shape his own reference has: the verb and the name, which file of how many,
    // a bar, the percentage, and a Cancel. Nothing else, and nothing once it is over.
    //
    // It used to be a line per transfer that stayed on screen after the transfer ended, carrying a sentence
    // about where the file went and whether its hash matched. Two of those sat stacked under his list
    // telling him stories about files he had already dealt with. A transfer that has ended is not on the
    // strip at all now: what went well needs no words, and what failed is said once on the status row.
    const going = [...bringing].filter(([, b]) => b.ended === '');
    // The strip keeps its own high-water mark of how many transfers it has ever drawn at once. A probe that
    // polls for an overlap sees it only if a poll lands inside it, which made a real fault look like a
    // flaky check; the strip counts every draw, so what it has shown cannot be missed.
    (window as unknown as { berthMostMoving?: number }).berthMostMoving =
      Math.max((window as unknown as { berthMostMoving?: number }).berthMostMoving ?? 0, going.length);
    for (const [i, [id, b]] of going.entries()) {
      const one = document.createElement('div');
      one.className = 'fb-moving-one';
      one.dataset['ask'] = String(id);
      const words = document.createElement('span');
      words.className = 'fb-x';
      if (b.asking !== '') {
        // The one thing that is not a number: the box already has a file of that name and the answer is his.
        const said = document.createElement('span');
        said.className = 'fb-x-said';
        said.textContent = `${shorten(b.asking, 28)} is already on the box: waiting on your answer`;
        words.append(said);
      } else {
        const verb = document.createElement('span');
        verb.className = 'fb-x-verb';
        verb.textContent = b.way === 'out' ? 'Uploading' : 'Downloading';
        const name = document.createElement('span');
        name.className = 'fb-x-name';
        const whole = b.landed === '' ? b.name : b.landed;
        name.textContent = shorten(whole, 34);
        name.title = whole;
        const which = document.createElement('span');
        which.className = 'fb-x-which';
        which.textContent = `[${i + 1}/${going.length}]`;
        // The bar is the line itself: what is moving is written inside it and the fill runs under the words,
        // rather than a sentence with a five-pixel bar beside it (his, 2026-11-21). Until the other end has
        // said how big the file is there is nothing to be a fraction of, so it fills none of it rather than
        // guessing.
        const part = b.of > 0 ? Math.min(1, b.got / b.of) : 0;
        words.classList.add('fb-x-track');
        words.dataset['part'] = String(Math.round(part * 100));
        const fill = document.createElement('span');
        fill.className = 'fb-x-fill';
        fill.style.width = `${(part * 100).toFixed(1)}%`;
        const pct = document.createElement('span');
        pct.className = 'fb-x-pct';
        pct.textContent = b.of > 0 ? `${Math.floor(part * 100)}%` : '';
        words.append(fill, verb, name, which, pct);
      }
      one.append(words);
      const stop = document.createElement('button');
      stop.className = 'fb-stop';
      stop.type = 'button';
      stop.title = 'Cancel this transfer';
      stop.setAttribute('aria-label', `Cancel ${b.name}`);
      stop.append(glyph('close'));
      const word = document.createElement('span');
      word.textContent = 'Cancel';
      stop.append(word);
      stop.addEventListener('click', () => {
        asker.ask({ id, do: 'cancel', path: '' });
      });
      one.append(stop);
      el.moving.append(one);
    }
  };

  // Making something draggable: the same two lines wherever it is done, so a row and a line in the strip
  // behave alike. The press is answered at once by the window (the dragging mark), and the file itself is
  // main's to hand over: a view holds a number, never a path (BUILD-RULES 2.18, plan B2.7).
  // What a row hands over is read when the drag begins, never when the row was built.
  //
  // A row used to be given one handler or the other at build time, by what was chosen at that moment. That
  // only worked while every press rebuilt the whole list, and rebuilding the list under his finger is what
  // stopped the drag from starting at all (see showMarks). Read here, both are true at once: the rows stay
  // put under the press, and a row chosen a moment ago hands over everything that is chosen now.
  // How far the hand must travel, with the button down, before a drag out really begins. Chromium starts
  // its own drag after about three pixels, which is a twitch rather than a decision: a press meant to
  // choose a row handed the file to Windows, and a drag begun that lightly is dropped as lightly. The
  // system's drag is main's to start in any case, so the weight is held here: the gesture is remembered at
  // dragstart and nothing is handed over until the hand has pulled this far.
  const PULL = 14;
  // Where the button went down, in the screen's own coordinates, so a pull is measured across a list that
  // may have scrolled under it.
  let pressAt: { x: number; y: number } | null = null;
  let pressDown = false;
  // A drag wanted but not yet earned: either waiting on the pull, or waiting on the file to be fetched.
  let pulling: { ids: number[]; names: string[]; mark: HTMLElement | null } | null = null;

  const pullingFar = (ev: MouseEvent): boolean =>
    pressAt !== null && Math.abs(ev.screenX - pressAt.x) + Math.abs(ev.screenY - pressAt.y) >= PULL;

  // Hands the files over, which is the moment the system's own drag begins. Everything before this is the
  // window making up its mind; from here the hand is holding real files.
  const handOver = (): void => {
    if (pulling === null || pulling.ids.length === 0) return;
    notAClick();
    const go = pulling;
    pulling = null;
    if (go.mark) go.mark.dataset['dragging'] = 'yes';
    handingOut = true;
    dropMark(false);
    draw();
    if (go.ids.length > 1) port.dragAll(go.ids);
    else port.drag(go.ids[0]!);
  };

  window.addEventListener('mousemove', (ev: MouseEvent) => {
    if (!pressDown || pulling === null) return;
    if (pulling.ids.length > 0 && pullingFar(ev)) handOver();
  });
  window.addEventListener('mouseup', () => {
    pressDown = false;
    pressAt = null;
    // Let go without pulling, or let go while the file was still coming: nothing was handed over and
    // nothing is left armed. The next drag is a new decision.
    if (pulling !== null) {
      for (const n of pulling.names) if (carryWanted.has(n)) carryWanted.delete(n);
      pulling = null;
    }
  });
  // The names a drag is waiting on, so the moment the last of them lands the drag can begin by itself.
  const carryWanted = new Set<string>();

  const dragFrom = (e: HTMLElement, ask: number, what: string): void => {
    e.draggable = true;
    e.title = `Drag ${what} out of this window`;
    e.addEventListener('dragstart', (ev) => {
      ev.preventDefault(); // the system's own drag takes over from here, started by main
      notAClick();
      const name = e.dataset['name'] ?? '';
      const alsoHere = chosen.has(name)
        ? shown(rows)
            .filter((x) => chosen.has(x.name))
            .map((x) => broughtOver(x.name))
            .filter((x): x is number => x !== undefined)
        : [];
      // The drag itself is the answer to the drag; the status row says nothing about it.
      // Armed, not handed over: the files go to Windows once the hand has pulled PULL pixels. A dragstart
      // arrives after a twitch, and a file handed over on a twitch is a file dropped on a twitch.
      pulling = { ids: alsoHere.length > 1 ? alsoHere : [ask], names: [name], mark: e };
      if (pressAt === null) handOver(); // no press to measure from (a probe, or the keyboard): go at once
    });
    e.addEventListener('dragend', () => {
      delete e.dataset['dragging'];
    });
  };

  // The same, for several at once: the window still holds numbers and never a path, and main hands the
  // system every file those numbers brought over, in one drag.

  // Which ask brought a file of this name over, if this tab brought it and it is still here. A row of the
  // list is dragged as the transfer that fetched it, so nothing new has to be remembered to say what it is.
  // The latest one, not the first: a file fetched twice has two lines, and a row must offer the copy that was
  // brought over last. If that last try failed, the row offers nothing at all, rather than quietly handing
  // over an older copy of a file that has since changed on the box.
  const broughtOver = (name: string): number | undefined => {
    // Of this folder, and of this tab. A file that is here on the PC is draggable from its own row, and
    // that row is the only handle it has now that the strip clears itself, so the mark has to outlive a
    // listing: a command finishing in the terminal lists the folder again, and that used to throw away
    // every finished transfer and with it every row's drag.
    const here = where || asked;
    for (const [id, b] of [...bringing].reverse()) if (b.way === 'in' && b.from === here && (b.landed === name || b.name === name)) return b.canDrag ? id : undefined;
    return carryReady.get(name);
  };

  // Everything he has chosen, fetched together, so a drag of several carries several. He chooses and then
  // drags, and until now only the row he pressed was ever fetched: the rest were not here, so they could
  // not go with it and he dragged them one at a time (his, 2026-11-22). Bounded by what one send may hold
  // and by the size a file may be for this, so choosing a folder of large files fetches nothing.
  const carryChosen = (quiet = false): void => {
    const want = shown(rows).filter((r) => chosen.has(r.name) && r.kind === 'file' && r.size <= GRAB_MAX);
    if (want.length < 2 || want.length > MOST_AT_ONCE) return;
    for (const r of want) carry(r, quiet);
  };

  // A press on a small file fetches it, so that a drag begun a moment later has something to carry. A file
  // already here is not fetched again; one too big for this is left to the download button, which says so.
  // quiet: start the fetch and draw nothing. A press is the one moment the list must not be rebuilt under
  // the hand: the element the press landed on is replaced, and the drag that was about to start on it never
  // happens. That is the same fault that killed the double press on 2026-11-21, and it would be worse here,
  // because the thing it breaks is the very drag this fetch exists to serve.
  const carry = (r: FileRow, quiet = false): void => {
    if (r.kind !== 'file' || r.size > GRAB_MAX) return;
    if (broughtOver(r.name) !== undefined) return;
    if ([...carryGoing.values()].includes(r.name)) return;
    const id = asker.ask({ do: 'grab', path: join(where || asked, r.name) });
    carryGoing.set(id, r.name);
    // Fetching a small file so it can be carried out is Berth's own doing, not an event of his.
    if (!quiet) draw();
  };

  const row = (r: FileRow, enter: (() => void) | undefined, id?: string) => {
    const e = document.createElement('div');
    e.className = `fb-row fb-${r.kind}`;
    if (id) e.id = id;
    e.dataset['name'] = r.name;
    e.dataset['kind'] = r.kind;
    // What the row is, in numbers, for the window's own tests to read: a probe that judged the order from the
    // words on screen would be judging how a size is written, not how the list is ordered.
    e.dataset['bytes'] = String(r.size);
    e.dataset['changed'] = String(r.mtime);
    if (chosen.has(r.name)) e.dataset['chosen'] = 'yes';
    if (justCame.has(r.name)) e.dataset['fresh'] = 'yes';
    e.setAttribute('aria-selected', chosen.has(r.name) ? 'true' : 'false');
    // Every row is a place the keyboard can stand. Which one holds the tab stop is settled after the whole
    // list is on screen, not here.
    e.setAttribute('role', 'option');
    // Fetched while the pointer rests on it, before any press. Windows is handed a real path at the
    // instant a drag begins, so the only first drag that can carry anything is one where the file is
    // already here. Fetching on the press was not early enough: he presses and pulls in one motion, and
    // the fetch is still running when the system asks what it is holding. The pointer comes to rest on a
    // row long before that, and that is the head start.
    //
    // It is small files only (what a carry allows at all), one at a time, and only after the pointer has
    // stayed: a hand sweeping down a folder starts nothing. Nothing is fetched twice, because carry()
    // refuses a name it already has or is already getting.
    let resting: number | undefined;
    e.addEventListener('mouseenter', () => {
      if (resting !== undefined) clearTimeout(resting);
      resting = window.setTimeout(() => {
        resting = undefined;
        if (carryGoing.size === 0) carry(r, true);
      }, 140);
    });
    e.addEventListener('mouseleave', () => {
      if (resting !== undefined) clearTimeout(resting);
      resting = undefined;
    });
    e.addEventListener('mousedown', (ev: MouseEvent) => {
      // Only the two buttons that mean something here. The mouse's own back and forward buttons are read by
      // the pane, and a row that redrew itself under them would be a row the pane never heard about.
      if (ev.button !== 0 && ev.button !== 2) return;
      // Where this gesture began, for the pull a drag out has to earn. In the screen's own coordinates:
      // the list can scroll under the hand, and a pull measured against a moving list is not a pull.
      if (ev.button === 0) {
        pressAt = { x: ev.screenX, y: ev.screenY };
        pressDown = true;
      }
      // The right button never changes what is chosen when it comes down on something already chosen: a menu
      // for several is opened by pressing one of them, and losing the rest to that press would be the opposite
      // of what was asked.
      if (ev.button === 2 && chosen.has(r.name)) {
        place(r.name, true);
        return;
      }
      // Nothing under this press rebuilds the list. See showMarks.
      chooseByPress(r.name, ev);
      place(r.name, true);
      showMarks();
      carry(r, true);
      carryChosen(true);
    });
    // What kind of thing this is, by the end of its name, so a folder of a hundred files can be read by
    // colour before it is read by word. The colours are the ones the approved direction already uses, muted
    // and each meaning one thing (BUILD-RULES 2.2 and 2.3); the shapes stay as they are.
    // What kind of thing this is: the picture of its own kind where Berth has one, and otherwise the shape
    // and the colour it has always had. A kind the table does not know keeps those, so nothing is ever drawn
    // as a guess.
    const own = id === 'fb-up' ? null : kindPicture(r.name, r.kind);
    const mark = own ?? glyph(id === 'fb-up' ? 'up' : r.kind);
    mark.classList.add('fb-ft', `fb-ft-${id === 'fb-up' ? 'up' : r.kind === 'file' ? byName(r.name) : r.kind}`);
    e.append(mark);
    const name = document.createElement('span');
    name.className = 'fb-name';
    // A name is data, never markup: it is set as text and nothing else, however it is written.
    name.textContent = r.name;
    name.title = r.name;
    // Size and time are columns of their own now, both on every row, rather than one column on the right
    // saying whatever the list happened to be ordered by. An order by time with no time on screen is an
    // order he has to take on trust, and a size set in the name's own weight shouts as loud as the name.
    const right = document.createElement('span');
    right.className = 'fb-size';
    // A size and its unit, ranged right so the numbers still line up. The word "link" used to sit here for
    // anything that was neither a file nor a folder, which put a word where sizes go and left nothing in the
    // column that could be lined up against anything. What a row is, is said by its own glyph and its
    // colour, which is where it belongs.
    right.textContent = r.kind === 'file' ? inUnit(r.size) : '';
    if (r.kind === 'file') right.title = size(r.size);
    const who = document.createElement('span');
    who.className = 'fb-owner';
    who.textContent = r.name === '..' ? '' : ownerOf(r);
    const when = document.createElement('span');
    when.className = 'fb-when';
    when.textContent = r.name === '..' || r.mtime <= 0 ? '' : whenShort(r.mtime, !off.has('time'));
    if (r.name !== '..' && r.mtime > 0) when.title = `last changed ${whenAs(r.mtime)}`;
    e.append(name, right, when, who);
    // A file this tab has already brought over is draggable from its own row too, not only from the strip:
    // the row is where a person is looking when they decide to take it somewhere.
    const brought = r.kind === 'file' ? broughtOver(r.name) : undefined;
    if (brought !== undefined) {
      e.classList.add('fb-on-pc');
      // Several at once are dragged from a row too, now that the strip clears itself: the row is where his
      // hand is, and a handle that only existed on a line left behind after a transfer was a handle that
      // had to leave something behind to exist.
      // What is chosen is read from what is chosen, never from the rows on screen: this runs while the list
      // is being built, and at that moment the old rows are already gone from the page. Asking the page
      // handed back nothing, so a drag of several chosen files quietly handed over one.
      const alsoHere = chosen.has(r.name)
        ? shown(rows)
            .filter((x) => chosen.has(x.name))
            .map((x) => broughtOver(x.name))
            .filter((x): x is number => x !== undefined)
        : [];
      if (alsoHere.length > 1) e.dataset['dragAll'] = String(alsoHere.length);
      dragFrom(e, brought, alsoHere.length > 1 ? `${alsoHere.length} files` : r.name);
    } else if (r.kind === 'file' && r.size <= GRAB_MAX) {
      // Not here yet. Windows is handed a real file when something is dragged out of this window, so Berth
      // fetches it first, and a drag begun before that fetch has landed has nothing to carry: it did
      // nothing at all and he had to drag a second time, with no word about why (his, 2026-11-22). The row
      // takes the drag anyway now: it starts the fetch if the press did not, and says it is coming.
      e.draggable = true;
      e.title = `${r.name} is being fetched so it can be dragged out`;
      e.addEventListener('dragstart', (ev) => {
        ev.preventDefault();
        notAClick();
        carry(r);
        carryChosen();
        const coming = [...carryGoing.values()];
        said = coming.includes(r.name)
          ? coming.length > 1
            ? `Fetching ${coming.length} files`
            : `Fetching ${shorten(r.name, 28)}`
          : `${shorten(r.name, 28)} too big: use Download`;
        // This drag is over, whatever happens next. Once preventDefault has been called on a dragstart
        // Chromium has ended the gesture, and asking main to begin a drag afterwards reaches nothing: the
        // hand is still holding the button and the system is no longer listening. That was tried on
        // 2026-11-23 and he reported the same two drags for the fourth time. The answer is not to rescue
        // this gesture but for the file to be here before it starts, which is what the hover fetch below
        // and the fetch on the press are for.
        draw();
      });
    }
    // A row that can be opened says so by the hand it shows. What a double press means is decided by the
    // list and not by this element, because this element does not live long enough: the press that chooses
    // the row redraws the list, so the second half of a double press would land on a row that was built
    // after the first half and the browser would have nothing to pair it with.
    if (enter) e.classList.add('fb-can-enter');
    // No buttons on a row under the hand. They were four glyphs that appeared and went as the pointer
    // moved, over the row he was reading, and he had them taken off (2026-11-21). Everything they did is
    // under the right button and on a key: Ctrl+S downloads, Delete deletes, F2 renames, Ctrl+H asks the
    // box for its own hash.
    return e;
  };

  // The buttons a row shows under the hand, in one thing that lies over the end of the row. They are not
  // cells: a cell would have a column of its own, and a column that comes and goes under the hand moves
  // every other column with it.
  const acts = (...buttons: HTMLElement[]): HTMLElement => {
    const box = document.createElement('span');
    box.className = 'fb-acts';
    box.append(...buttons);
    return box;
  };

  // The button on a row that gives the thing on it a new name. It is on the row for the same reason the
  // others are: it acts on that row and nothing else. Ctrl is not needed, so the key is F2, which is the key
  // this does on Windows and the one his hands already know from the app this replaces.
  const renameBtn = (name: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = 'fb-get fb-rename';
    b.type = 'button';
    b.title = 'Give this a new name (F2)';
    b.setAttribute('aria-label', `Give ${name} a new name`);
    b.tabIndex = -1;
    b.append(glyph('rename'));
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      place(name);
      askToRename(name);
    });
    return b;
  };

  // What a row is for, found from its name: the same thing a double-click on it does.
  const opener = (name: string): (() => void) | undefined => {
    const here = where || asked;
    if (name === '..') {
      const up = parent(here);
      return up === '' ? undefined : () => goTo(up);
    }
    const r = rows.find((x) => x.name === name);
    if (!r) return undefined;
    if (r.kind === 'folder') return () => goTo(join(here, r.name));
    if (r.kind === 'file') return () => openFile(join(here, r.name), r.name, r.size);
    return undefined;
  };

  // The names on screen now, in the order they are drawn, which is the order the arrows move through.
  const names = (): string[] => [...el.list.querySelectorAll<HTMLElement>('.fb-row')].map((e) => e.dataset['name'] ?? '');

  // Moving the place redraws the list, and the drawing is what carries the focus to the row that now holds
  // the tab stop: one way of doing it, used by the arrows, by a click and by every page that arrives, rather
  // than a second one here that only some of those would go through.
  const place = (name: string, quiet = false): void => {
    if (name === '' || standing === name) return;
    standing = name;
    said = '';
    if (quiet) showMarks();
    else draw();
  };

  // What is chosen and where the keyboard stands, shown on the rows that are already on screen.
  //
  // Everything a press changes about a row is a mark on it, and a mark can be moved without building the row
  // again. It used to be drawn by rebuilding the whole list, and a list rebuilt while his finger is down
  // takes away the very element he is pressing: the drag that was about to begin on it never begins, which
  // is why the first drag of a file did nothing and the second worked (his, 2026-11-22, twice). It is the
  // same fault that killed the double press on 2026-11-21, and here it breaks a gesture that cannot be
  // counted and put back together afterwards.
  const showMarks = (): void => {
    const list = document.getElementById('fb-list');
    if (!list) return;
    // The chosen files that are already on this PC: what a drag of any one of them would carry.
    const here = shown(rows)
      .filter((x) => chosen.has(x.name))
      .map((x) => broughtOver(x.name))
      .filter((x): x is number => x !== undefined);
    for (const e of list.querySelectorAll<HTMLElement>('.fb-row')) {
      const name = e.dataset['name'] ?? '';
      if (chosen.has(name)) e.dataset['chosen'] = 'yes';
      else delete e.dataset['chosen'];
      // Found: the mark has done its work and goes, so the next listing's arrival is the only one wearing it.
      if (chosen.has(name) && justCame.delete(name)) delete e.dataset['fresh'];
      e.setAttribute('aria-selected', chosen.has(name) ? 'true' : 'false');
      e.tabIndex = name === standing ? 0 : -1;
      // What this row would hand over if it were dragged now. It is a mark like the others and it changes
      // with the choosing, so it is kept here rather than at the moment the row was built: a row built
      // before he chose its neighbour would otherwise go on saying it stands for itself alone.
      if (chosen.has(name) && here.length > 1) e.dataset['dragAll'] = String(here.length);
      else delete e.dataset['dragAll'];
    }
    drawFoot();
  };

  // The three gestures every file list shares: a press chooses one, Ctrl adds or takes one away, Shift takes
  // everything between what was last pressed and this. The way up is never chosen: it is the window's own way
  // out of a folder, not a thing on the box.
  const choosable = (): string[] => names().filter((n) => n !== '..');
  const chooseOne = (name: string): void => {
    chosen = name === '..' ? new Set() : new Set([name]);
    anchor = name === '..' ? '' : name;
  };
  const chooseAlso = (name: string): void => {
    if (name === '..') return;
    if (chosen.has(name)) chosen.delete(name);
    else chosen.add(name);
    anchor = name;
  };
  const chooseTo = (name: string): void => {
    const all = choosable();
    const from = all.indexOf(anchor === '' ? name : anchor);
    const to = all.indexOf(name);
    if (from < 0 || to < 0) {
      chooseOne(name);
      return;
    }
    chosen = new Set(all.slice(Math.min(from, to), Math.max(from, to) + 1));
  };
  const chooseByPress = (name: string, e: MouseEvent | KeyboardEvent): void => {
    if (e.shiftKey) chooseTo(name);
    else if (e.ctrlKey || e.metaKey) chooseAlso(name);
    else chooseOne(name);
  };

  // ---- A press dragged across the empty part of the list takes everything it covers ----
  //
  // The band begins on the empty part of the list and nowhere else: a press that begins on a row is that row
  // being taken, and on a head it is that column being ordered by, both of which already mean something. This
  // is where every file list a person has used puts it, his own MobaXterm included.
  //
  // While the band is being dragged the rows it covers are marked where they stand rather than the whole pane
  // being drawn again: a draw empties the list, and the band lives in it, so drawing would take the band out
  // of the page under the hand holding it. The pane is drawn once, at the end.
  const band = document.createElement('div');
  band.className = 'fb-band';
  band.id = 'fb-band';
  band.hidden = true;
  // What is chosen, written onto the rows that are already drawn. This says nothing about which rows exist:
  // it is the same set the draw reads, put onto the page without building it again.
  const markChosen = (): void => {
    for (const e of el.list.querySelectorAll<HTMLElement>('.fb-row')) {
      const name = e.dataset['name'] ?? '';
      const yes = chosen.has(name);
      if (yes) e.dataset['chosen'] = 'yes';
      else delete e.dataset['chosen'];
      e.setAttribute('aria-selected', yes ? 'true' : 'false');
    }
    drawFoot();
  };
  el.list.addEventListener('mousedown', (ev: MouseEvent) => {
    if (ev.button !== 0 || bin.open) return;
    const on = ev.target instanceof Element ? ev.target : null;
    if (on === null || on.closest('.fb-row') !== null || on.closest('.fb-head') !== null) return;
    // Where the press landed, in the list's own content, so the band stays over the same rows when the list
    // is scrolled under it.
    const box = () => el.list.getBoundingClientRect();
    const startX = ev.clientX - box().left + el.list.scrollLeft;
    const startY = ev.clientY - box().top + el.list.scrollTop;
    const was = new Set(chosen);
    const adding = ev.ctrlKey || ev.metaKey || ev.shiftKey;
    if (!adding) chosen = new Set();
    let moved = false;
    el.list.append(band);
    const drag = (m: MouseEvent): void => {
      const at = box();
      const nowX = m.clientX - at.left + el.list.scrollLeft;
      const nowY = m.clientY - at.top + el.list.scrollTop;
      // A press that has not really moved is a press, not a band: without this, a plain click on the empty
      // part would flash a band of nothing across the pane.
      if (!moved && Math.abs(nowX - startX) < 4 && Math.abs(nowY - startY) < 4) return;
      moved = true;
      band.hidden = false;
      band.style.left = `${Math.min(startX, nowX)}px`;
      band.style.top = `${Math.min(startY, nowY)}px`;
      band.style.width = `${Math.abs(nowX - startX)}px`;
      band.style.height = `${Math.abs(nowY - startY)}px`;
      // Which rows it covers, read from where they really are on screen rather than from their order: a row
      // is covered when the band and the row overlap at all, which is what a person sees it do.
      const over = band.getBoundingClientRect();
      const under = new Set<string>();
      for (const e of el.list.querySelectorAll<HTMLElement>('.fb-row')) {
        const name = e.dataset['name'] ?? '';
        if (name === '' || name === '..') continue;
        const r = e.getBoundingClientRect();
        if (r.bottom > over.top && r.top < over.bottom) under.add(name);
      }
      chosen = adding ? new Set([...was, ...under]) : under;
      markChosen();
    };
    const done = (): void => {
      window.removeEventListener('mousemove', drag);
      window.removeEventListener('mouseup', done);
      band.hidden = true;
      band.remove();
      // Nothing was dragged, so nothing was chosen by a band: a press on the empty part of a list clears what
      // is chosen, which is what every file list does and what a person presses there to do.
      if (!moved && !adding) chosen = new Set();
      anchor = '';
      draw();
    };
    window.addEventListener('mousemove', drag);
    window.addEventListener('mouseup', done);
    ev.preventDefault();
  });
  // How much is chosen, in bytes, counting only the files: a folder's own size says nothing about what is in it.
  const chosenBytes = (): number => rows.filter((r) => chosen.has(r.name) && r.kind === 'file').reduce((n, r) => n + r.size, 0);

  const step = (by: number, e?: KeyboardEvent): void => {
    const all = names();
    if (all.length === 0) return;
    const now = all.indexOf(standing);
    const want = now < 0 ? (by > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, now + by));
    const to = all[want]!;
    // Moving with Shift held takes everything between where the run began and where it now stands; moving
    // without it starts a new run of one. A list whose arrows move a frame but choose nothing is a list that
    // cannot be worked from the keyboard at all.
    if (e?.shiftKey) chooseTo(to);
    else chooseOne(to);
    const moved = standing !== to;
    place(to);
    if (!moved) draw();
  };

  // Enter on a row does what a double-click does. A row that is neither a file nor a folder opens nothing and
  // says what it is, rather than leaving the press unanswered.
  const enterHere = (): void => {
    if (standing === '') return;
    const go = opener(standing);
    if (go) {
      go();
      return;
    }
    const r = rows.find((x) => x.name === standing);
    said = r ? `${r.name}: ${r.kind === 'unknown' ? 'unknown kind' : `a ${r.kind}`}, not opened` : 'That row is gone';
    draw();
  };

  // Bringing a file over to the PC. The view says which file on its own box, and nothing else: where it lands
  // and what it is called there are main's (plan B2.7). One file can be brought over once at a time.
  const bring = (name: string): void => {
    const r = rows.find((x) => x.name === name);
    if (!r) return;
    if (r.kind !== 'file' && r.kind !== 'folder') {
      said = `${name}: a ${r.kind}, not downloaded`;
      draw();
      return;
    }
    for (const b of bringing.values()) {
      if (b.name === name && b.ended === '') {
        // Already on its way. A press that looked as if it did nothing is the silence this app is built
        // not to have, so the line that is already there is named rather than the press being swallowed.
        said = `Already downloading ${shorten(name, 28)}`;
        draw();
        return;
      }
    }
    const id = asker.ask({ do: 'get', path: join(where || asked, name) });
    bringing.set(id, { name, from: where || asked, way: 'in', got: 0, of: r.size, began: performance.now(), at: performance.now(), rate: 0, landed: '', mark: '', markWhy: '', renamed: '', replaced: false, asking: '', tookUpAt: 0, ended: '', canDrag: false, folder: r.kind === 'folder' });
    draw();
  };

  // Deleting, and the trash it goes into. Nothing is removed: the window asks main, main asks the engine, and
  // the engine moves it into the trash on its own disk. What the window does here is ask first, with what
  // would go in front of the person, and then say where it went (BUILD-RULES 2.20, plan B4.4).
  const askToDelete = (names: string[]): void => {
    const want = names.filter((n) => n !== '..' && rows.some((r) => r.name === n));
    if (want.length === 0) return;
    const picked = rows.filter((r) => want.includes(r.name));
    goingToTrash = {
      names: want,
      folders: picked.filter((r) => r.kind === 'folder').length,
      bytes: picked.filter((r) => r.kind === 'file').reduce((n, r) => n + r.size, 0),
      // Each thing as the list has it, so the question draws the same row the window's own questions draw:
      // a glyph for what it is, its name, and what it weighs beside it.
      each: picked.map((r) => ({ name: r.name, folder: r.kind === 'folder', bytes: r.kind === 'file' ? r.size : -1 })),
    };
    draw();
  };
  // What a press on Delete means: everything chosen, or the row it is standing on when nothing is.
  const toDelete = (): string[] => (chosen.size > 0 ? names().filter((n) => chosen.has(n)) : standing === '' || standing === '..' ? [] : [standing]);

  const reallyDelete = (): void => {
    const going = goingToTrash;
    goingToTrash = null;
    if (!going) return;
    bin.busy = true;
    bin.said = '';
    batch = going.names.length > 1 ? { want: going.names.length, done: 0, failed: 0 } : null;
    // Forever only where this disk can hold no trash, and the engine checks that for itself before it
    // removes anything: this flag asks, it does not decide.
    for (const name of going.names) asker.ask(noTrashHere ? { do: 'delete', path: join(where || asked, name), forever: true } : { do: 'delete', path: join(where || asked, name) });
    // Nothing stays chosen that is on its way to the trash: what is chosen is what the next press acts on.
    chosen = new Set();
    anchor = '';
    draw();
  };

  // A new name for one thing, and a new folder in the folder on screen. The panel is the same for both: a
  // field with one name in it and one press either way. What a box would refuse is said here first, before
  // anything leaves the window, so a name that cannot work is answered at once instead of after a round trip
  // (BUILD-RULES 2.20). The box is still the one that decides: it checks the same things again.
  const askToRename = (name: string): void => {
    if (name === '' || name === '..') return;
    if (!rows.some((x) => x.name === name)) return;
    naming = { mode: 'rename', was: name, name, busy: false, said: '', id: 0 };
    draw();
  };

  const askForFolder = (): void => {
    naming = { mode: 'folder', was: '', name: '', busy: false, said: '', id: 0 };
    draw();
  };

  // What is wrong with a name, in words, or an empty string when nothing is. The rules are the box's own
  // (src/main/main.ts holds to them too), said here as a person would hear them.
  const wrongWith = (name: string): string => {
    if (name === '') return 'Type a name';
    if (name === '.' || name === '..') return 'That name is a folder\u2019s own shorthand, so nothing can be called it';
    if (name.includes('/')) return 'A name cannot hold a slash: that would be a path to somewhere else';
    if (name.length > 255) return 'That name is longer than a box will take';
    for (const ch of name) {
      const c = ch.codePointAt(0) ?? 0;
      if (c < 0x20 || c === 0x7f) return 'That name holds something that is not a character a name can hold';
    }
    return '';
  };

  const reallyName = (): void => {
    const n = naming;
    if (!n || n.busy) return;
    const name = n.name;
    const wrong = wrongWith(name);
    if (wrong !== '') {
      n.said = wrong;
      draw();
      return;
    }
    if (n.mode === 'rename' && name === n.was) {
      naming = null;
      draw();
      return;
    }
    if (rows.some((x) => x.name === name)) {
      n.said = NAME_WHY['already-there']!;
      draw();
      return;
    }
    n.busy = true;
    n.said = '';
    n.id = asker.ask(
      n.mode === 'rename' ? { do: 'rename', path: join(where || asked, n.was), name } : { do: 'folder', path: where || asked, name },
    );
    draw();
  };

  // keep: a line said before this, to carry across the refresh. An emptying lists the trash again the
  // moment it is done, and this used to begin every listing with nothing said, so the one line reporting
  // what the emptying could not take was wiped by the refresh the emptying itself asked for.
  const openTrash = (keep = ''): void => {
    bin = { open: true, where: '', rows: [], busy: true, said: keep, state: '' };
    askingTrash = asker.ask({ do: 'trash', path: where || asked });
    draw();
  };

  // The emptying that happens by itself when a tab comes up: the same thing the button does, but it says
  // nothing at all when there was nothing old enough, because that is not news, and nothing when the disk
  // cannot hold a trash, because a tab coming up is not the place to say so.
  let emptiedOnce = false;
  let quietly = false;
  // What has been in this disk's trash longer than the box keeps things goes once per tab. It waits for the
  // box to have said where the tab really is: a tab opened at the account's home asks for ".", which is not
  // a path, so the engine refused it and the emptying quietly never happened for any such tab. What decides
  // which disk the trash is on is the folder the box named, not the one we asked for.
  let emptyWhenKnown = false;
  const emptyOldTrash = (): void => {
    if (emptiedOnce) return;
    if (where === '') {
      emptyWhenKnown = true;
      return;
    }
    emptiedOnce = true;
    quietly = true;
    asker.ask({ do: 'empty', path: where });
  };

  const emptyTrash = (): void => {
    bin.busy = true;
    bin.said = '';
    asker.ask({ do: 'empty', path: where || asked });
    draw();
  };

  const putBack = (name: string): void => {
    bin.busy = true;
    bin.said = '';
    asker.ask({ do: 'restore', path: where || asked, name });
    draw();
  };

  // A box's own hash of one of its files, because a person asked for it. sha256 is what a transfer compares;
  // md5 is here because people still paste md5 at each other, and it is the only other hash a box may ever be
  // asked for (plan B2.5, entry 3). What comes back can be copied, and an expected one can be pasted in and
  // compared here, so nobody has to compare sixty-four characters by eye.
  type Hashing = { name: string; which: 'sha256' | 'md5'; hash: string; fault: string; expected: string };
  let hashing: Hashing | null = null;
  // The trash of the disk the folder on screen is on: what is in it, and what the last thing done to it was.
  // said: what was just done to the trash, written by an action. state: what the trash is, written by every
  // listing. Two places, so that neither can write over the other.
  type Binned = { open: boolean; where: string; rows: TrashedRow[]; busy: boolean; said: string; state: string };
  let bin: Binned = { open: false, where: '', rows: [], busy: false, said: '', state: '' };
  let askingTrash = 0;
  // What is going to the trash: every name he chose, not the one row the keyboard happened to stand on. A
  // delete is the one act in this app that must never act on something he did not mean, so the dialog names
  // what goes and the count is his own count, the one the foot was showing him.
  let goingToTrash: { names: string[]; folders: number; bytes: number; each: { name: string; folder: boolean; bytes: number }[] } | null = null;
  // A batch of deletes in flight: one ask each, and what is said at the end is the count rather than whichever
  // of them the box happened to answer last.
  let batch: { want: number; done: number; failed: number } | null = null;
  // The one listing a send asks for, once the last file of it has landed.
  let afterSends: ReturnType<typeof setTimeout> | null = null;
  // Naming something: a new name for what is there, or one new folder. Both are the same panel, because both
  // are one name typed and one press, and the box is not asked until the name could be a name at all.
  let naming: { mode: 'rename' | 'folder'; was: string; name: string; busy: boolean; said: string; id: number } | null = null;
  // Which row the list should stand on once the next listing arrives: what was just renamed or just made, so
  // the eye and the keyboard both end up on the thing that changed rather than back at the top.
  let standNext = '';
  // And what the foot should say once it arrives: a listing clears whatever was said, because it is a new
  // folder's worth of rows, so a word about what just changed has to be carried across it.
  let sayNext = '';
  // The naming panel's own field, kept for as long as the panel is open so that a redraw puts the same field
  // back rather than a new one: a new one loses the caret, and with it a person's place in the name.
  let nameField: HTMLInputElement | null = null;
  let namePanel: HTMLElement | null = null;
  type TrashedRow = { name: string; from: string; when: number; size: number; kind: string };

  const askHash = (name: string, which: 'sha256' | 'md5'): void => {
    const r = rows.find((x) => x.name === name);
    if (!r || r.kind !== 'file') return;
    hashing = { name, which, hash: '', fault: '', expected: '' };
    asker.ask({ do: 'hash', path: join(where || asked, name), which });
    draw();
  };

  // ---- A file dragged in from Windows ----
  //
  // The thing he does every day, and what he said MobaXterm does that Berth could not. The page's part is the
  // smallest it can be: it says which folder on the box the drop was over, and it hands the drop's own files
  // to the preload, which is the only side that may learn where a file lives on this PC (plan B2.7). A File a
  // page made for itself has no path, so this cannot be turned into a page naming a file of its own choosing.
  //
  // A drag of something that is not a file at all, a selection of text or an address, is said rather than
  // ignored: a drop that does nothing and says nothing is a drop he will try again.
  // Whether a drag that left this very pane is still in the hand. A drag out passes back over the pane
  // carrying files, which is indistinguishable from a file arriving from Windows, and it ends wherever the
  // hand lets go: over another app there is no leave, no drop and no end of any kind for this page to hear.
  // So it is main that says when such a drag is over, and until it does the pane does not offer itself as a
  // place to drop what it is itself handing out.
  let handingOut = false;
  let ringFor: number | undefined;
  const dropMark = (on: boolean): void => {
    at.dataset['dropping'] = on && !handingOut ? 'yes' : 'no';
    if (ringFor !== undefined) clearTimeout(ringFor);
    ringFor = undefined;
    // A drag that ends outside this window sends no leave and no drop, and one the system gives up on
    // sends nothing at all: the ring sat on a pane with no drag anywhere until the tab was closed, which
    // he reported three times. dragover arrives many times a second while a drag is over the pane, so the
    // ring lives on that heartbeat and goes out by itself the moment it stops. This covers every cause of
    // a drag ending quietly rather than the one cause I happened to find.
    if (at.dataset['dropping'] === 'yes') {
      ringFor = window.setTimeout(() => {
        at.dataset['dropping'] = 'no';
        ringFor = undefined;
      }, 400);
    }
  };
  const carriesFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
  for (const kind of ['dragenter', 'dragover'] as const) {
    at.addEventListener(kind, (e: DragEvent) => {
      if (!carriesFiles(e) || bin.open || (where || asked) === '') return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      dropMark(true);
    });
  }
  at.addEventListener('dragleave', (e: DragEvent) => {
    if (e.relatedTarget instanceof Node && at.contains(e.relatedTarget)) return;
    dropMark(false);
  });
  at.addEventListener('drop', (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dropMark(false);
    const here = where || asked;
    if (here === '' || bin.open) return;
    // A drag that left this pane passes back over this pane, and if his hand lets go there it reads as a
    // file arriving from Windows: Berth offered to send the box its own file back and asked whether to
    // replace it with itself (his, 2026-11-23: "my hand drops it back in the file browser and i get this
    // dialog although the drag never left the app"). While this pane is the one handing out, a drop on it
    // is that same file coming home and means nothing.
    if (handingOut) {
      said = '';
      draw();
      return;
    }
    const files = [...(e.dataTransfer?.files ?? [])];
    const took = files.length === 0 ? 0 : port.dropped(files, here);
    // A file dropped in shows itself on the strip as it goes over; only the case where nothing could be
    // taken has anything to say.
    if (took === 0) said = 'Nothing to send';
    draw();
  });

  // Sending a file from the PC to this folder on the box. The view says the folder and nothing else: which
  // file leaves this PC is answered in the system's own chooser, which only a person can answer (plan B2.7).
  const send = (): void => {
    const here = where || asked;
    if (here === '' || busy) return;
    const id = asker.ask({ do: 'put', path: here });
    bringing.set(id, { name: 'a file from the PC', from: where || asked, way: 'out', got: 0, of: 0, began: performance.now(), at: performance.now(), rate: 0, landed: '', mark: '', markWhy: '', renamed: '', replaced: false, asking: '', tookUpAt: 0, ended: '', canDrag: false });
    draw();
  };

  // The list is reached by the keyboard, not only by a mouse: Tab lands on it, the arrows move inside it, and
  // Enter opens what a double-click would. Anything with Ctrl, Alt or the Windows key is not the list's: those
  // belong to the window itself or to the box.
  // Escape keeps whatever is being asked about, from anywhere in the pane.
  // F5: this folder, listed again. Every window that lists anything answers it, and the pane's own refresh
  // has lived only in what happens after a transfer, a rename or a delete until now. It asks the box for the
  // folder it is already in, so nothing about where he is changes: not the way back, not the way forward,
  // and not the filter he typed, because listing the same folder again is not going anywhere.
  at.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'F5' || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    listAgain();
  });

  at.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || (!goingToTrash && !naming)) return;
    goingToTrash = null;
    naming = null;
    draw();
    e.preventDefault();
  });

  el.list.addEventListener('keydown', (e: KeyboardEvent) => {
    // The one press with Ctrl the list answers: bringing the file it is standing on over to the PC. It is the
    // save key, it is not a key a window or a box has any use for here, and the list is not a terminal.
    if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 's' || e.key === 'S')) {
      // Everything chosen, or the row it stands on when nothing is: the same reach the delete has, because
      // choosing five and bringing one over is the same broken promise in the other direction. Folders and
      // what is already on its way say so for themselves, one line each, inside bring.
      const want = chosen.size > 0 ? names().filter((n) => chosen.has(n)) : standing === '' || standing === '..' ? [] : [standing];
      for (const n of want) bring(n);
      e.preventDefault();
      return;
    }
    // And the one other: asking the box for its own hash of the file the list is standing on. Shift makes it
    // md5, which is the only other hash a box may ever be asked for.
    // Everything in the folder. It goes here, above the guard that turns every other press with Ctrl away:
    // put below it, this was never reached at all, which is what the probe found.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'a' || e.key === 'A')) {
      chosen = new Set(choosable());
      anchor = chosen.size > 0 ? [...chosen][0]! : '';
      if (chosen.size === 0) said = '';
      carryChosen();
      draw();
      e.preventDefault();
      return;
    }
    if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'h' || e.key === 'H')) {
      askHash(standing, e.shiftKey ? 'md5' : 'sha256');
      e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const all = names();
    if (e.key === 'Delete') {
      askToDelete(toDelete());
    } else if (e.key === 'F2') {
      askToRename(standing);
    } else if (e.key === 'ArrowDown') step(1, e);
    else if (e.key === 'ArrowUp') step(-1, e);
    else if (e.key === 'Home') place(all[0] ?? '');
    else if (e.key === 'End') place(all[all.length - 1] ?? '');
    else if (e.key === 'PageDown') step(10, e);
    else if (e.key === 'PageUp') step(-10, e);
    else if (e.key === 'Enter' || e.key === ' ') enterHere();
    else if (e.key === 'ArrowRight') {
      if (rows.find((x) => x.name === standing)?.kind !== 'folder') return;
      enterHere();
    } else if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
      const up = parent(where || asked);
      if (up === '') return;
      goTo(up);
    } else return;
    e.preventDefault();
  });

  return {
    open: goTo,
    again: (quiet = false) => listAgain(quiet),
    pinnedAre: (paths) => {
      if (JSON.stringify(paths) === JSON.stringify(pinned)) return;
      pinned = [...paths];
      draw();
    },
    onNeed: (cb) => {
      needTold = cb;
      tellNeed();
    },
    boxHasBeen: (paths) => {
      if (JSON.stringify(paths) === JSON.stringify(boxBeen)) return;
      boxBeen = [...paths];
      if (recentOpen) draw();
    },
    emptyOldTrash,
    shown: () => where,
    rows: () => rows.length,
    draw,
  };
}

// How long ago something was, in the words a person uses for it.
function howLongAgo(when: number): string {
  const ago = Date.now() / 1000 - when;
  if (ago < 90) return 'a moment ago';
  if (ago < 5400) return `${Math.round(ago / 60)} minutes ago`;
  if (ago < 36 * 3600) return `${Math.round(ago / 3600)} hours ago`;
  return `${Math.round(ago / 86400)} days ago`;
}

// A length of time in the words a person uses for it, never more exactly than it is worth saying.
function howLong(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 360) / 10}h`;
}

// The folder above this one, or nothing at the very top.
function parent(p: string): string {
  if (p === '' || p === '/') return '';
  const cut = p.replace(/\/+$/, '').lastIndexOf('/');
  if (cut < 0) return '';
  return cut === 0 ? '/' : p.slice(0, cut);
}

function join(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}

// Sizes as decided: 812 B, 23.4 KB, 9.8 GB; one decimal under 100, none above.
//
// 1024 to a kilobyte, which is what MobaXterm counts and what Windows shows him in Explorer after he
// downloads the file (his, 2026-11-15, and again 2026-11-22: "lets follow mobaxterm eh?"). This stepped at
// 1000 for everything but the file list, so the same file could read two ways inside one window. One rule
// for every size in the app.
export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n / 1024;
  let at = 0;
  while (v >= 1024 && at < units.length - 1) {
    v /= 1024;
    at++;
  }
  return `${v < 100 ? v.toFixed(1) : Math.round(v)} ${units[at]}`;
}


// A path cut in the middle, keeping both ends: "/srv/.../ledger/logs".
export function shorten(p: string, most: number): string {
  if (p.length <= most) return p;
  const keepEnd = Math.max(8, Math.floor((most - 3) * 0.6));
  const keepStart = most - 3 - keepEnd;
  return `${p.slice(0, keepStart)}\u2026${p.slice(p.length - keepEnd)}`;
}

// The app's own glyphs, drawn for this pane: each kind of thing in a folder says what it is without reading
// (BUILD-RULES 2.1). They are built here rather than taken from the window's set, because a tab's page holds
// no part of the window.
// What kind of file a name says it is. Only the end of the name is read: a box is asked nothing for this, and
// nothing is opened to find out. A name with no end to read, which is most of what sits in /etc, is a plain
// file and wears the plain colour.
const KINDS: Record<string, string> = {
  zip: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive', zst: 'archive', '7z': 'archive', rar: 'archive',
  log: 'log', out: 'log', err: 'log',
  txt: 'text', text: 'text', rst: 'text',
  md: 'markdown', markdown: 'markdown',
  sh: 'script', bash: 'script', zsh: 'script', ps1: 'script', bat: 'script', cmd: 'script', py: 'script', rb: 'script', pl: 'script',
  conf: 'config', cfg: 'config', ini: 'config', toml: 'config', yaml: 'config', yml: 'config', env: 'config', service: 'config', timer: 'config',
  json: 'json',
  js: 'code', ts: 'code', tsx: 'code', jsx: 'code', mjs: 'code', cjs: 'code', go: 'code', c: 'code', h: 'code', cc: 'code', cpp: 'code', hpp: 'code', rs: 'code', java: 'code', php: 'code', css: 'code', html: 'code', htm: 'code', xml: 'code',
  sql: 'sql', db: 'sql', sqlite: 'sql',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', svg: 'image', webp: 'image', ico: 'image', bmp: 'image',
};

function byName(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return 'file';
  return KINDS[name.slice(dot + 1).toLowerCase()] ?? 'file';
}

export const SHAPES: Record<string, string> = {
  folder: 'M2.5 4.5h4l1.5 1.5h5.5v7h-11z',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3',
  link: 'M6.5 9.5l3-3M5.5 7.5l-1 1a2.1 2.1 0 0 0 3 3l1-1M10.5 8.5l1-1a2.1 2.1 0 0 0-3-3l-1 1',
  pipe: 'M3 8h4a2 2 0 0 1 2 2v3M13 8H9',
  device: 'M3.5 3.5h9v9h-9zM6 6h4v4H6',
  socket: 'M8 2.5v4M4.5 6.5h7v3a3.5 3.5 0 0 1-7 0zM8 13v1.5',
  unknown: 'M8 11.5v.25M6.2 6a1.8 1.8 0 1 1 1.8 2.2v1',
  up: 'M8 12.5V4M4.5 7.5L8 4l3.5 3.5',
  down: 'M8 3.5V12M4.5 8.5L8 12l3.5-3.5',
  find: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M10 10l3.5 3.5',
  zoomIn: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M10 10l3.5 3.5M5.2 7H8.8M7 5.2v3.6',
  zoomOut: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M10 10l3.5 3.5M5.2 7H8.8',
  // A plain tick, and nothing around it. It was a tick inside a ring, which at the size this is drawn reads
  // as a blob and not as a mark that means yes (his, 2026-11-27: "make sure the glyph is a real X for not
  // copied, right mark for copied"). Beside `close`, which is a plain cross, the two now say yes and no at
  // a glance and share no ink. The pane had no tick at all before this.
  checked: 'M3.5 8.4l3.2 3.2L12.5 5',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  bring: 'M8 2.5v7M5 6.5L8 9.5l3-3M3.5 12.5h9',
  send: 'M8 9.5v-7M5 5.5L8 2.5l3 3M3.5 12.5h9',
  sum: 'M4.5 3.5h7l-4 4.5 4 4.5h-7',
  copy: 'M5.5 5.5h7.5v7.5h-7.5zM3 10.5V3h7.5',
  bin: 'M3.5 4.5h9M6 4.5V3h4v1.5M4.5 4.5l.75 8.5h5.5l.75-8.5M7 7v3.5M9 7v3.5',
  back: 'M3.5 8.5h7a2.5 2.5 0 0 0 0-5H7M6 11L3.5 8.5 6 6',
  // The same arrow the window's own set draws for refreshing, written as one path: one shape for one
  // meaning across both windows, rather than each of them having its own idea of what listing again looks
  // like (BUILD-RULES 2.13, and the reason the menu itself was moved out of this pane).
  refresh: 'M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 3v2.5H10',
  // Going back and forward through the folders this tab has been in. Their own glyphs: the one above means
  // putting a thing back from the trash, which is a different act and may not share a picture with this.
  wayBack: 'M10 3.5L5.5 8l4.5 4.5',
  wayForward: 'M6 3.5L10.5 8 6 12.5',
  recent: 'M4 6.5L8 10.5l4-4',
  // The same pin the shell draws (src/ui/glyphs.tsx), so one thing does not wear two shapes in one window.
  // Drawn as one path here because this pane's glyphs are one path each.
  pin: 'M6 2.5h4l-.5 4 2 2H4.5l2-2zM8 8.5v5',
  // Narrowing the list: a lens, drawn as the one glyph a person already reads as "look for".
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.5 10.5l3 3',
  // The four columns the list can be ordered by: letters, a stack with weight at its foot, a clock, and a
  // person. The person is the same shape the shell draws for a person, so the two windows do not each have
  // their own idea of what one looks like.
  name: 'M3.5 4.5h9M3.5 8h6M3.5 11.5h3',
  size: 'M4.5 3.5h7M3.5 7h9M2.5 10.5h11M2.5 13h11',
  clock: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.5l2.5 1.5',
  user: 'M8 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4',
  // Naming: a pencil for a new name, and the same folder as above with a plus in it for a new folder. Both
  // are the shape a person already reads as the thing, and neither is a word in a picture.
  rename: 'M9.5 3.5l3 3-6 6h-3v-3zM8 5l3 3',
  newfolder: 'M2.5 4.5h4l1.5 1.5h5.5v7h-11zM8 8.5v3.5M6.25 10.25h3.5',
};

// Which kind of file a name says it is. The answer is a key of Berth's own table and never the file's own
// letters, so a file on a box called "../../etc/passwd" reaches nothing at all.
function kindOf(name: string, kind: string): string | undefined {
  // Every folder wears the same shape. The icon set carries a picture per folder name, so two folders
  // beside each other wore different pictures because of what they were called (his, 2026-11-21: "the
  // server is a folder the launcher is a folder too but both got different icons"). A folder is a folder;
  // what tells it from a file is its own shape and its own colour.
  if (kind === 'folder') return undefined;
  if (kind !== 'file') return undefined;
  const whole = BY_NAME[name.toLowerCase()];
  if (whole !== undefined) return whole;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return BY_END[name.slice(dot + 1).toLowerCase()];
}
// The picture for that kind, drawn as a picture: an <img> of a file this app ships. The first try read the
// file with fetch and put the shapes into the page, and the page's own policy refused it, rightly: there is
// no connect-src here and there is no reason to add one. A picture loaded as a picture runs nothing, and
// img-src was already the app's own files, so this asks for nothing the page did not already have.
function kindPicture(name: string, what: string): HTMLImageElement | null {
  const kind = kindOf(name, what);
  if (kind === undefined) return null;
  const img = document.createElement('img');
  img.className = 'fb-glyph fb-ft-own';
  img.src = `filetypes/${kind}.svg`;
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  img.dataset['kind'] = kind;
  return img;
}

export function glyph(kind: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'fb-glyph');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', SHAPES[kind] ?? SHAPES['unknown']!);
  svg.append(path);
  return svg;
}
