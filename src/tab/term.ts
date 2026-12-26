// The tab's terminal: the terminal library with Berth's limits around it (plan B3).
//   - What a box prints is drawn; what a box may not do through it, and the few fixed answers it may get, are
//     in guards.ts.
//   - Paste is not the library's: its own paste, and text dropped onto it, are switched off here. Paste is
//     main's work, from a key or a click it saw itself.
//   - Output is counted as taken only once the terminal has worked through it, so a box sends ahead of the
//     window by a fixed amount at most.
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { guard } from './guards';
import { boxColouredPrompt } from './prompt-paint';
import { readDefinition, spansFor, type Definition, type Slot } from './syntax';

// The library gives its cell sizes and colours as <style> elements made at run time, which this page's content
// policy refuses (no inline styles, on purpose). Each is given a stylesheet object instead: the same rules,
// applied by script, with the policy left as strict as it is. The self-test fails on any refusal by the policy.
function stylesWithoutInline(): void {
  const make = document.createElement.bind(document) as (tag: string, o?: ElementCreationOptions) => HTMLElement;
  document.createElement = ((tag: string, o?: ElementCreationOptions) => {
    if (tag.toLowerCase() !== 'style') return make(tag, o);
    // In the <style>'s place goes an element that holds nothing and shows nothing; its rules live in the sheet.
    const el = make('span');
    el.hidden = true;
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    Object.defineProperty(el, 'textContent', { configurable: true, get: () => '', set: (css: string) => sheet.replaceSync(String(css)) });
    Object.defineProperty(el, 'sheet', { configurable: true, get: () => sheet });
    const remove = el.remove.bind(el);
    el.remove = () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      remove();
    };
    return el;
  }) as typeof document.createElement;
}

// Berth's colours for what a box prints in colour: muted, the hue carrying the meaning (direction A).
// The terminal's colours are his MobaXterm's, value for value, exported from it on 2026-11-21
// (Settings, Terminal, Default color settings, save: "Current global color theme") and copied here. They are
// not a taste of this app's: a box sends colour numbers and the terminal decides what each number looks
// like, so anything of mine here makes the same bytes come out a different picture than the one he has
// worked in for years. Berth's own colours, the box colour, the path bar, the file pane, are not these and
// are untouched.
//   Black=30,30,30        BoldBlack=128,128,128    Red=255,96,96      BoldRed=255,128,128
//   Green=14,177,108      BoldGreen=24,237,147     Yellow=190,190,18  BoldYellow=222,220,18
//   Blue=18,150,190       BoldBlue=27,186,233      Magenta=255,77,255 BoldMagenta=255,125,255
//   Cyan=84,204,239       BoldCyan=142,221,244     White=204,204,204  BoldWhite=204,204,204
//   ForegroundColour=236,236,236  BackgroundColour=30,30,30  CursorColour=180,180,192
// The two that are not in his file are the selection colours, which MobaXterm keeps elsewhere; those stay
// Berth's own.
const THEME = {
  background: '#1e1e1e',
  foreground: '#ececec',
  cursor: '#b4b4c0',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#33485a',
  selectionInactiveBackground: '#2a3844',
  black: '#1e1e1e',
  red: '#ff6060',
  green: '#0eb16c',
  yellow: '#bebe12',
  blue: '#1296be',
  magenta: '#ff4dff',
  cyan: '#54ccef',
  white: '#cccccc',
  brightBlack: '#808080',
  brightRed: '#ff8080',
  brightGreen: '#18ed93',
  brightYellow: '#dedc12',
  brightBlue: '#1bbae9',
  brightMagenta: '#ff7dff',
  brightCyan: '#8eddf4',
  brightWhite: '#cccccc',
};
// Words to draw as words. No control character reaches the terminal (the escape character with them, so
// nothing in the text can be obeyed or answered); each is drawn as its picture instead, so nothing a box said is
// dropped unseen. The marks that turn the reading direction round are drawn as the unknown-character mark.
// Line ends and tabs are kept; a line end is made the terminal's own.
export function inert(text: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const c = ch.codePointAt(0)!;
    if (ch === '\n') out += '\r\n';
    else if (ch === '\t') out += ch;
    else if (c < 0x20) out += String.fromCodePoint(0x2400 + c);
    else if (c === 0x7f) out += String.fromCodePoint(0x2421);
    else if (c >= 0x80 && c <= 0x9f) out += String.fromCodePoint(0xfffd);
    else if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x200e || c === 0x200f || c === 0x061c) out += String.fromCodePoint(0xfffd);
    else out += ch;
  }
  return out;
}

// What a press on a block is asking for.
export type BlockWanted = 'output' | 'output-to-file' | 'command' | 'command-and-output';

export interface Term {
  ready: Promise<void>; // drawn, in its own typeface: a cell has its true size from here on
  write(bytes: Uint8Array, done: () => void): void;
  note(text: string): void; // a line of Berth's own, never a box's
  // Everything above the cursor's row, up into the scrollback, so the row the cursor is on is the top of the
  // terminal. Drawn in this view only: nothing is sent to the box, and every line is still there scrolling up.
  // Returns how many rows went up.
  lift(): number;
  words(text: string): void; // a box's words that are not a program's output (its sign-in text): drawn, never obeyed
  size(): { cols: number; rows: number };
  fit(): boolean; // true when the size changed
  // How large its letters are, in the same eight steps the file list beside it uses, so the two panes answer
  // the same keys the same way. Returns where it ended up and, when a press changed nothing, which end it is
  // standing at: a press that changes nothing still has to answer (BUILD-RULES 2.18).
  zoom(to: 'in' | 'out' | 'own'): { at: number; end: 'small' | 'large' | 'own' | '' };
  zoomAt(): number;
  zoomSet(at: number): void;
  // Something is running on the box, or the box is waiting at its prompt. While something runs, the cursor
  // is not a still block: a block that does not move is the one thing on screen that says "stuck" (his,
  // 2026-11-22). Berth draws its own mark at the cursor instead, which moves while the box works.
  working(on: boolean): void;
  focus(): void;
  text(): string; // everything on screen and scrolled out, for the lab
  held(): number; // how many lines the terminal is holding, on screen and scrolled out
  spot(text: string): { x: number; y: number; hand: boolean } | null; // where these words are drawn, and whether the pointer is a hand; for the lab
  links(row: number): string[]; // what the app would treat as an address to open on this row; for the lab
  bracketedPaste(): boolean;
  // Which of the two renderers is drawing: 'webgl' or 'plain'. There is no third answer and no 'we do not
  // know': a terminal that quietly fell back to the plain one is a terminal whose prompt has no colour in it,
  // and that is a thing the window has to be able to say (his rule: nothing ever fails silently).
  drawnBy(): 'webgl' | 'plain';
  // What the block marks did with each prompt's colour: how many rows Berth painted in the box's colour, and
  // how many it left exactly as they arrived because the box had coloured the prompt itself. A colour he sets
  // on the box with PS1 is drawn by the terminal; the only thing that could cover it is Berth's own paint, so
  // the two are counted and a probe can hold that the box wins.
  promptPaint(): { painted: number; left: number };
  // What MobaXterm's rules painted on the rows now on screen. The colour itself can only be seen on a
  // machine with a graphics renderer, so this is what a probe reads instead: the row, the span and the
  // slot of their definition it came from.
  nowPainted(): { row: number; from: number; to: number; slot: Slot; text: string; ink: string; fill: string | null }[];
  // MobaXterm's own definition, as text, handed over by main with the tab's settings.
  colourRules(text: string): void;
  theme: Readonly<Record<string, string>>;
  viewport(): { top: number; bottom: number };
  // Everything the terminal holds, selected and given back: what Ctrl+Shift+A copies. Ctrl+A is the shell's
  // own and is never taken from him.
  takeAll(): string;
  // The same text, read from the buffer and nothing selected. Selecting is what copies in this app, so the
  // whole terminal on its way to a file must not go through a selection: saving a file is not a press that
  // may quietly take over what is on his clipboard.
  whole(): string;
  // The lines the box has printed since this was last asked, with the one the cursor sits on marked: what
  // reads the shape of a prompt (src/tab/blocks.ts). It is given lines from the terminal's own buffer, where
  // every escape sequence has already been acted on, so nothing reading them has to understand a terminal.
  since(row: number): { lines: { text: string; atCursor: boolean }[]; next: number };
  // One block: the prompt at this row is drawn in the box's own colour, with a line above it, so one command
  // and its output can be told from the next at a glance. It is the thing he said matters most about a
  // terminal (2026-11-15 07:32). Returns a way to take it off again.
  // The press on a block, and what was asked of it: a plain press takes what the command printed to the
  // clipboard and a press with Shift held puts it in a file, as they always have; the three the right
  // button adds are the command on its own, the command with its output under it, and the output into a
  // file. One callback with a word rather than four, because they are four answers to the same question:
  // what of this block do you want.
  // Returns a way to take the block off again, and a way to ask where its row is now. A row number does not
  // stay still: once the scrollback is full the oldest lines are dropped and every row below them means a
  // different line, so a block that kept the number it was made with would copy somebody else's output. The
  // marker drawn with the block follows its own line, and that is what this asks.
  blockAt(row: number, width: number, colour: string, press: (what: BlockWanted) => void): { off(): void; rowNow(): number } | null;
  // What one block printed: the rows after the prompt at this row, up to the next prompt or the end.
  outputAfter(row: number, until: number): string;
  rows(): number; // how many rows the terminal holds, on screen and scrolled out
  lineAt(row: number): string; // one row of what it holds, as a person sees it: the prompt's own row, for the command on it
  // The block the last right press landed on, asked for one of the four things a block can give. False when
  // that press was not on a block at all, or the block it was on has gone since.
  blockPressed(what: BlockWanted): boolean;
  hasSelection(): boolean; // something is selected in it right now
  unselect(): boolean; // the selection goes; true when there was one
  selection(): string; // what is selected in it right now, for the clipboard
  clear(): void; // everything it holds, on screen and scrolled out, goes
  // The last right press on this terminal, and whether it asked for a menu rather than a paste. Main's own
  // `context-menu` event carries no modifier, so when main asks what a press landed on this is the answer:
  // Shift held means the menu, and so does the press landing on a block's mark, whose own menu is about that
  // one command. A press older than a moment is no answer at all, which is why the time is here.
  rightPress(): { at: number; menu: boolean; onBlock: boolean } | null;
  // Finding words in what the box has printed, on screen and scrolled out. It is a read of the terminal's
  // own buffer and nothing else: not one byte goes to the box, which is the rule for every key this app
  // takes (B2.5). Returns which match it landed on and how many there are, because a highlight on its own
  // does not say whether there is another one further up.
  find(what: string, way: 'next' | 'back'): { found: boolean; at: number; of: number };
  findOff(): void; // the highlights and the selection the search made, gone
}

// A web address in a box's output. Only http and https, only as far as a character that cannot be in one, and
// never a trailing character that is almost always the sentence's, not the address's.
const ADDRESS = /\bhttps?:\/\/[^\s<>"'`{}|\\^[\]]+/g;
const TRAILING = /[.,;:!?)\]}'"]+$/;

// The one size the terminal starts at: his MobaXterm's MobaFont 10, which is 13.33px. Every zoom step is
// measured from it and the face is waited for at it, so there is one number and not three. It was three,
// and Ctrl and nought put the terminal back to a size it had never been at.
const SIZE = 13.3;

export function openTerminal(host: HTMLElement, out: { typed(bytes: Uint8Array): void; selected(text: string): void; nothingToCopy(): void; link(url: string): void; bell(): void }): Term {
  stylesWithoutInline();
  const term = new Terminal({
    // His own MobaXterm: MobaFont at size 10, bold shown as the brighter colour, antialiased, no ligatures
    // (Settings, Terminal, Default font settings, read from his install on 2026-11-21). MobaFont is their
    // own build of DejaVu and is not ours to ship; DejaVu Sans Mono is what it was made from. Size 10 is
    // 13.33px, and his MobaXterm's rows measure 14px against Berth's 21px in the same window, so the line
    // height is 1.05 and not 1.2. Measured from his own two screenshots, not guessed at.
    fontFamily: "'DejaVu Sans Mono', 'Plex Mono', monospace",
    fontSize: SIZE,
    fontWeight: '400',
    fontWeightBold: '700',
    lineHeight: 1.05,
    cursorBlink: false,
    cursorStyle: 'block',
    scrollback: 30_000,
    theme: THEME,
    // Was false, and is true since 2026-11-17 for one thing only: marking a row and drawing over it, which
    // is how one command and its output are told from the next (B3). It widens what this app may call in
    // the library, not what a box may do through the terminal: that list is in B3 and is unchanged. The
    // library is pinned, so a proposed API changing under us happens at a version bump and not on its own.
    allowProposedApi: true,
    altClickMovesCursor: false, // it would type arrow keys for a click
    rightClickSelectsWord: false,
    // What a double press takes as one word. The library's own default breaks on spaces and brackets and
    // nothing else, and this was measured before it was changed: a double press on the path in
    // demo@lab-box:/srv/ledger$ took the whole of it, prompt and all. On a box what he double-presses is a
    // path, a host, a user or a hash, so the shell's own punctuation breaks a word and the characters that
    // live inside those four do not: the slash, the dot, the dash, the underscore and the plus are left out
    // of this on purpose, or /var/log/syslog, lab-box, a dotted name and a flag would each come apart.
    wordSeparator: ' ()[]{}\'",;:@$=&|<>*?!~^\u0060',
    linkHandler: null,
    windowOptions: {}, // nothing about the window may be asked or set by a box
    screenReaderMode: false,
  });
  // The bell a box rings. The terminal does nothing with it here: it is handed on, and what is said about it
  // is main's, in main's own words, in the one place those words live.
  term.onBell(() => out.bell());
  const encoder = new TextEncoder();
  const send = (text: string): void => out.typed(encoder.encode(text));
  guard(term, send);
  term.onData(send); // keys, and the mouse and focus reports a program on the box asked for
  term.onBinary((data) => out.typed(Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff)));
  // The terminal is drawn once its typeface is there: a cell measured in another face has another size, and
  // the box would be told a size that is not the view's. What arrives before is kept and drawn then.
  // Addresses a box prints are found here, by us: the library opens nothing by itself (its own handler is off,
  // and a link hidden behind other words is refused before the library sees it, in guards.ts). A plain click
  // does nothing at all; Ctrl+click asks main, which shows the whole address on the window's own surface.
  const addresses = (row: number): { text: string; at: number }[] => {
    // The row is the window's own, counted from the top of what is shown; the buffer counts from the top of
    // everything, scrolled-out lines included.
    const text = term.buffer.active.getLine(term.buffer.active.viewportY + row - 1)?.translateToString(true) ?? '';
    const found: { text: string; at: number }[] = [];
    for (const m of text.matchAll(ADDRESS)) {
      const url = m[0].replace(TRAILING, '');
      if (url.length >= 11 && url.length <= 2048) found.push({ text: url, at: m.index });
    }
    return found;
  };
  const provider: import('@xterm/xterm').ILinkProvider = {
    provideLinks(row, give) {
      const found = addresses(row).map((a) => ({
        range: { start: { x: a.at + 1, y: row }, end: { x: a.at + a.text.length, y: row } },
        text: a.text,
        activate: (e: MouseEvent, where: string) => {
          if (!e.ctrlKey) return; // a plain click in a terminal is a selection, never an opening
          out.link(where);
        },
      }));
      give(found.length > 0 ? found : undefined);
    },
  };
  term.registerLinkProvider(provider);

  // Which renderer ended up drawing. The plain one ignores a colour set on a decoration, so the prompt's own
  // letters can only be coloured by the WebGL one (his, 2026-11-18 night, after a proposal to rewrite
  // the bytes a box sent and he refused it). A machine with no WebGL, or one whose context is lost while it
  // runs, falls back to the plain renderer and the window says which it is drawing with.
  let drawnBy: 'webgl' | 'plain' = 'plain';
  const paint = { painted: 0, left: 0 };

  // MobaXterm's syntax highlighting, drawn from MobaXterm's own definition. The colours are the slots of
  // that file read against this terminal's palette, which is his MobaXterm's palette: nothing here picks a
  // colour.
  //
  // **The word's own letters are coloured, and nothing is filled behind them.** This shipped once as a
  // fill, and it was wrong: the filled blocks in his screenshots were his own awk script's reverse-video
  // codes in the game log, which the box sends, and were first read as MobaXterm's doing. In his
  // window `for`, `printf` and an IP address are coloured letters on the same background as everything
  // else. The cost of getting it backwards is in his own words: "what the fk is this joke".
  const INK: Record<Slot, string> = {
    underline: THEME.foreground,
    red: THEME.red,
    green: THEME.green,
    yellow: THEME.yellow,
    blue: THEME.blue,
    magenta: THEME.magenta,
    cyan: THEME.cyan,
    blinking: THEME.brightWhite,
  };
  // The one he has on. Which definition is his to choose once the list is in Settings; until then it is
  // the one his own install was set to, and it is read as a file, so a word he adds is a line in it.
  const DEFINITION = 'syntax/6-keywords-shell.msyn';
  // A screenful at a time. The ceiling is per row and not per screen, because a ceiling on the screen is a
  // screen that is coloured at the top and plain at the bottom: he met exactly that, and the words below
  // the four hundredth were his `while`, `if`, `else`, `ACCEPTED` and `REFUSED`. A row cannot hold more
  // than its own columns' worth of words, so the row's own ceiling is the honest one and it is never
  // reached by real output; what it stops is a pathological line, which is what it was for.
  const PAINT_PER_ROW = 96;
  let syntax: Definition | null = null;
  let lit = true;
  // What was asked of the renderer, kept beside what was drawn. The plain renderer puts no colour on a
  // decoration's element at all, so the only honest way for a probe to hold that the letters are coloured
  // and nothing is filled is to read the options this code really passed.
  const painted = new Map<number, { text: string; marks: { dispose(): void }[]; asked: { from: number; to: number; slot: Slot; ink: string; fill: string | null }[] }>();
  const unpaint = (row: number): void => {
    const was = painted.get(row);
    if (!was) return;
    for (const d of was.marks) d.dispose();
    painted.delete(row);
  };
  const repaint = (): void => {
    if (syntax === null || !lit) return;
    const b = term.buffer.active;
    const top = b.viewportY;
    const bottom = Math.min(b.length - 1, top + term.rows - 1);
    for (const row of [...painted.keys()]) if (row < top || row > bottom) unpaint(row);
    for (let row = top; row <= bottom; row++) {
      const line = b.getLine(row);
      if (!line) continue;
      const text = line.translateToString(true);
      const was = painted.get(row);
      if (was !== undefined && was.text === text) continue;
      unpaint(row);
      if (text.trim() === '') continue;
      const spans = spansFor(syntax, text);
      const marks: { dispose(): void }[] = [];
      const asked: { from: number; to: number; slot: Slot; ink: string; fill: string | null }[] = [];
      if (spans.length > 0) {
        const at = row - b.baseY;
        const marker = at >= -b.length && at <= term.rows ? term.registerMarker(at - b.cursorY) : undefined;
        if (marker) {
          marks.push(marker);
          let room = PAINT_PER_ROW;
          for (const span of spans) {
            if (room-- <= 0) break;
            const want = {
              marker,
              x: span.from,
              width: Math.max(1, span.to - span.from),
              height: 1,
              foregroundColor: INK[span.slot],
            };
            asked.push({ from: span.from, to: span.to, slot: span.slot, ink: want.foregroundColor, fill: (want as { backgroundColor?: string }).backgroundColor ?? null });
            const mark = term.registerDecoration(want);
            // Their underline slot is an underline and not a colour: it is what carries a web address in
            // their definition, and an address in his window is underlined in the text's own colour.
            // Every decoration Berth draws itself says so on the element. The search addon draws its marks
            // the same way, and without this the two cannot be told apart on the page: the probe that
            // checks Escape takes the find marks off was counting the colouring as marks it had left
            // behind, which is a check measuring the wrong thing rather than a fault in the app.
            if (mark) mark.onRender((el) => el.classList.add('berth-ink', ...(span.slot === 'underline' ? ['term-underline'] : [])));
            if (mark) marks.push(mark);
          }
        }
      }
      painted.set(row, { text, marks, asked });
    }
  };
  const forgetPaint = (): void => {
    for (const row of [...painted.keys()]) unpaint(row);
  };
  // A definition the app cannot read is said where Berth's own words live, in the terminal's head, and
  // never in its output, which is what the box said. The terminal keeps drawing the box's own colours.
  const noRules = (): void => {
    const said = document.getElementById('term-drawn');
    if (!said) return;
    said.hidden = false;
    said.textContent = 'no colouring rules';
    said.title = `Berth could not read its colouring rules (${DEFINITION}), so the terminal is drawing the box's own colours only.`;
  };
  // Which renderer is drawing is said in the terminal's own head and never in its output: the output is what
  // the box said, and a line of Berth's own in it is a line he has to tell from the box's. It shows only
  // while the renderer is the plain one, which is the state worth saying.
  const sayPlain = (): void => {
    const said = document.getElementById('term-drawn');
    if (!said) return;
    said.hidden = false;
    said.textContent = 'no graphics renderer';
    said.title = 'This machine has no graphics renderer, so the prompt keeps its shape but not its colour.';
  };
  const wearRenderer = (t: Terminal): 'webgl' | 'plain' => {
    try {
      const gl = new WebglAddon();
      // A context can be taken away at any time: a machine asleep, a driver replaced, too many contexts open.
      // When it goes, the addon is dropped and the terminal keeps drawing with the plain renderer rather than
      // stopping. Nothing is thrown away but the renderer.
      gl.onContextLoss(() => {
        gl.dispose();
        drawnBy = 'plain';
        // Said once, in Berth's own words, because a prompt that quietly stops being coloured is a terminal
        // that has changed under him with nothing saying so.
        sayPlain();
      });
      t.loadAddon(gl);
      return 'webgl';
    } catch {
      return 'plain';
    }
  };

  // Finding words in the scrollback. The addon reads the terminal's own buffer, marks what it finds and says
  // how many it found; nothing is sent to the box. The marks are muted ambers, the hue this app uses for
  // something to look at, with the one he is standing on brighter than the rest.
  const search = new SearchAddon({ highlightLimit: 2000 });
  const FOUND = {
    matchBackground: '#4a3d1c',
    matchBorder: '#6b5a2e',
    matchOverviewRuler: '#6b5a2e',
    activeMatchBackground: '#8a6d2c',
    activeMatchBorder: '#b08f3d',
    activeMatchColorOverviewRuler: '#b08f3d',
  };
  let foundAt = -1;
  let foundOf = 0;
  search.onDidChangeResults((r) => {
    foundAt = r.resultIndex;
    foundOf = r.resultCount;
  });

  // The terminal's own face and its own size, waited for before the terminal measures a cell: a terminal
  // that measures itself against a fallback face lays its grid out to the wrong width and then redraws.
  // This said Plex Mono at 13.5px after the face changed to DejaVu at 13.3, and the probe that reads the
  // size after Ctrl and nought caught it.
  const FACE = `${SIZE}px 'DejaVu Sans Mono'`;
  // Asking for the two faces is not the same as the page having them: `load` answers for the face it was
  // asked for, and the terminal measures a cell against whatever the page is drawing with at that moment.
  // Waiting for the document's own fonts to settle as well is what makes the first measurement the real
  // one, instead of a cell measured against the fallback and a grid that jumps when the face arrives.
  const ready = Promise.all([document.fonts.load(FACE), document.fonts.load(`700 ${FACE}`)])
    .then(async () => {
      await document.fonts.ready;
    })
    .then(
    () => undefined,
    () => undefined, // a face that will not load is said by the self-test; the terminal still opens
  ).then(() => {
    term.open(host);
    term.loadAddon(search);
    // The highlight layer rides on the renderer's own beat: whatever is on screen is painted, and nothing
    // that is not. A row already painted with the same text is left alone, so a screen that has not
    // changed costs one string comparison a row.
    term.onRender(() => {
      repaint();
      placeWorking();
    });
    // The rules arrive from main with the tab's other settings. The page never names a file and has no
    // connect-src to fetch one with, both on purpose.
    drawnBy = wearRenderer(term);
    // A machine with no graphics renderer at all is said as well, once, at the start: a prompt that is not
    // coloured is a thing he would otherwise put down to Berth not doing what it said it would.
    if (drawnBy === 'plain') sayPlain();
  });

  // A right press on the terminal is remembered, and its default is never prevented, because main must see
  // the same press to decide what it means: a paste is main's alone (plan B2.7, B3). Shift held is what asks
  // for the menu instead, as his reference client does.
  // Which block each mark on the screen belongs to, so a right press on one can be answered about that one
  // command. Keyed by the element the library draws, which is the only thing a press can hand back.
  const blockOfMark = new WeakMap<HTMLElement, (what: BlockWanted) => void>();
  let rightAt: { at: number; menu: boolean; onBlock: boolean; press: ((what: BlockWanted) => void) | null } | null = null;
  host.addEventListener('contextmenu', (e) => {
    const mark = (e.target as HTMLElement | null)?.closest<HTMLElement>('.berth-block-copy') ?? null;
    const press = mark ? blockOfMark.get(mark) ?? null : null;
    // A press on a block's mark asks for that block's menu whether or not Shift was held: the mark is
    // Berth's own, not the box's text, and a paste into the middle of it would mean nothing.
    rightAt = { at: Date.now(), menu: e.shiftKey || press !== null, onBlock: press !== null, press };
  }, true);

  // Paste and drop are not the terminal's to take: main pastes, from a key or click it saw itself.
  for (const type of ['paste', 'drop', 'dragover', 'dragenter'] as const) {
    host.addEventListener(type, (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
  }
  host.addEventListener('beforeinput', (e) => {
    const kind = (e as InputEvent).inputType;
    if (kind === 'insertFromPaste' || kind === 'insertFromDrop' || kind === 'insertFromYank') { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // Select to copy: what is selected is offered to main once the selection has settled.
  //
  // Dragging below the output selects the empty grid under it, because a terminal is a grid of cells
  // whether or not anything was ever written in them ("why i can select empty lines? remove this", his,
  // 2026-11-21). What is copied is trimmed of that, and his own selection is never touched: an earlier
  // answer narrowed the selection itself and, where that worked out to nothing, cleared it, so selecting
  // copied nothing at all and his clipboard kept what was in it before.
  let settle = 0;
  // The copy happens when his hand lets go, not a breath and a half later. The wait exists so that a copy
  // is not made of every stage of a drag, but it also meant the whole thing hung on a timer: anything that
  // changed the selection inside that window, a click to put the cursor somewhere being the obvious one,
  // left the last change carrying nothing and the clipboard keeping what it had, with not one word said.
  // The press that ends the selection is the moment to answer, so it is answered there too.
  const sendNow = (): void => {
    clearTimeout(settle);
    settle = 0;
    const raw = term.getSelection();
    const text = raw.replace(/[ \t]*(\r?\n[ \t]*)+$/, '');
    if (text !== '') return out.selected(text);
    // Nothing to copy, and he is told rather than left to find out at the paste. A selection of nothing but
    // blank grid is the one case where this is not a fault, and it is still worth a line: he selected
    // something and the clipboard did not change (his, 2026-11-23, after ten reports).
    if (raw !== '') out.nothingToCopy();
  };
  // Only the release that ends a selection he has just drawn, and never any other release.
  //
  // This copied whenever a release happened and anything at all was selected, which is not the same thing
  // and cost him real work (his, 2026-11-27): he selected output here, pasted it into a message, was given a
  // command, copied that command, came back, clicked into the terminal to paste it, and Berth copied its
  // own old selection over the top of what he had just copied. He pasted the output back instead of the
  // command. A click to put the keyboard somewhere is not a copy, and the selection sitting there from ten
  // minutes ago is not news.
  //
  // What a release is for here is only to say "do it now" to a copy that is already owed: the selection
  // settles 150ms after it stops changing, and a hand that lets go and switches away is gone before that.
  // So a release flushes a copy that is waiting, and does nothing at all when none is.
  // A copy happens because of something he did in this terminal, now, and for no other reason. Not because
  // a selection still exists, not because the window came back to the front, not because something else
  // moved the selection. His hand is the whole of what makes a copy, and anything that reaches the
  // clipboard without it is Berth writing over work he did somewhere else.
  //
  // He met the far end of that on 2026-11-27: he selected output here, pasted it into a message, was handed a
  // command, copied that command, came back, and what Berth pasted was its own old selection. What exactly
  // put it back on the clipboard was never pinned down, and that is the reason this is a gate on the whole
  // class rather than a fix for one path through it: every road to the clipboard now goes past his hand.
  let handIsOn = false;
  let owed = false;
  // What was selected when his hand went down, so the end of the gesture can tell a selection he just made
  // from one that was already sitting there.
  let was = '';
  // On the way down, not on the way up: the terminal handles its own presses and stops them going further,
  // so a listener waiting for them to bubble never hears a single one. Two probes that drag with real
  // presses went red the moment this was added without it, which is what a probe written as the gesture is
  // for (2026-11-27).
  host.addEventListener('mousedown', () => {
    was = term.getSelection();
    handIsOn = true;
  }, true);
  // Shift with an arrow, Home or End is how a selection is made without the mouse, and it is his hand too.
  host.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!e.shiftKey) return;
    if (!handIsOn) was = term.getSelection();
    handIsOn = true;
  }, true);
  // The hand comes up wherever it comes up. This listened on the terminal alone, so a drag let go past its
  // edge, over the file pane or outside the window, left the hand marked as down for good, and the next
  // selection anything made, his or not, was copied as though he had made it (2026-12-22, found by the probe
  // that guards exactly that). A window that loses the pointer altogether ends the gesture too.
  const handUp = (): void => {
    if (!handIsOn) return;
    handIsOn = false;
    owed = false;
    clearTimeout(settle);
  };
  window.addEventListener('blur', handUp);
  window.addEventListener('pointercancel', handUp, true);
  window.addEventListener('mouseup', (e: MouseEvent) => {
    if (!handIsOn) return;
    // Let go off the terminal: the gesture ends there. What he selected up to that point is still his
    // and still copied, which is what letting go means; only the hand is no longer on.
    if (!(e.target instanceof Node && host.contains(e.target))) {
      const now = term.getSelection();
      handIsOn = false;
      owed = false;
      clearTimeout(settle);
      if (now !== '' && now !== was) sendNow();
    }
  }, true);
  host.addEventListener('mouseup', () => {
    if (!handIsOn) return;
    handIsOn = false;
    owed = false;
    clearTimeout(settle);
    // The terminal settles its selection after the hand comes up, not before, so what was selected is read
    // on the next frame rather than in the same breath as the release. Read in the same breath it is still
    // what it was before the drag, and the drag copies nothing at all.
    requestAnimationFrame(() => {
      const now = term.getSelection();
      // Something, and not the same something that was already there when he pressed. A press that lands
      // on a selection made ten minutes ago and changes nothing is not a copy.
      if (now !== '' && now !== was) sendNow();
    });
  }, true);
  term.onSelectionChange(() => {
    if (!handIsOn) return; // nothing he is doing right now asked for this
    owed = true;
    clearTimeout(settle);
    settle = window.setTimeout(() => {
      if (!owed) return;
      owed = false;
      // What is copied is trimmed, and his selection is left exactly as he drew it. This used to narrow
      // the selection itself, and where it worked out to nothing it cleared it: then selecting copied
      // nothing at all, and the clipboard kept whatever was in it before. He met that with a screenshot
      // he could not get rid of. The grid below the last line the box wrote is blank, so dragging into it
      // brought two dozen empty lines with the text; taking those off the copy answers that without ever
      // touching what he has selected.
      sendNow();
    }, 150);
  });

  // ---- What a box that is working looks like ----
  // A command is running and the box has printed nothing yet: the only thing on screen is the cursor, and a
  // block that does not move reads as a window that has died (his, 2026-11-22: "instead of this generic
  // stuck cursor ... so we know the terminal is not stuck"). While something runs, Berth draws its own mark
  // over the cursor's cell and that mark moves. Nothing is sent anywhere and the box's own output is never
  // drawn over: the mark is one decoration on the cursor's row, and it goes the moment the prompt is back.
  let workingOn = false;
  let workingMark: { dispose(): void } | null = null;
  let workingRow = -1;
  const dropWorking = (): void => {
    workingMark?.dispose();
    workingMark = null;
    workingRow = -1;
  };
  const placeWorking = (): void => {
    if (!workingOn) return dropWorking();
    const b = term.buffer.active;
    const row = b.baseY + b.cursorY;
    if (workingMark && workingRow === row) return;
    dropWorking();
    const marker = term.registerMarker(0);
    if (!marker) return;
    workingRow = row;
    const mark = term.registerDecoration({ marker, x: Math.max(0, b.cursorX), width: 1, height: 1 });
    if (!mark) return;
    mark.onRender((el) => {
      if (el.dataset['berth'] === 'working') return;
      el.dataset['berth'] = 'working';
      el.classList.add('berth-working');
    });
    workingMark = mark;
  };

  // The size is the host's, in whole cells. A cell's size is read off the grid the library has drawn.
  const cell = (): { w: number; h: number } | null => {
    const screen = host.querySelector('.xterm-screen')?.getBoundingClientRect();
    return screen && screen.width > 0 && screen.height > 0 ? { w: screen.width / term.cols, h: screen.height / term.rows } : null;
  };
  const fit = (): boolean => {
    const c = cell();
    if (!c) return false;
    const cols = Math.max(20, Math.min(500, Math.floor((host.clientWidth - 14) / c.w)));
    // Two pixels held back, so the last row is a whole row. A cell can be a fraction of a pixel high, and
    // the fractions add up down the grid until the bottom row is drawn half inside the pane and clipped:
    // he met that, a prompt cut through the middle at the foot of the terminal. A row fewer is better than
    // a row he cannot read.
    const rows = Math.max(5, Math.min(300, Math.floor((host.clientHeight - 2) / c.h)));
    if (cols === term.cols && rows === term.rows) return false;
    term.resize(cols, rows);
    // Every row moves when the grid changes, and the paint is held per row with the text that was on it.
    // Without this the cache says a row is already painted while its decorations belong to the old grid,
    // and the colour simply disappears until the box prints something new. He met exactly that, zooming.
    forgetPaint();
    repaint();
    return true;
  };

  // The same eight steps as the file list, around the terminal's own 13.5px. A terminal is read for hours,
  // so the steps are the pane's and not the browser's zoom, which would take the whole view and the list
  // with it.
  const STEPS = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
  let stepAt = STEPS.indexOf(1);
  // The one size the terminal starts at, and the one every step is measured from. It was written down
  // twice, here and in the terminal's own options, and when the face changed to his MobaXterm's the two
  // stopped agreeing: Ctrl and nought put the terminal back to a size it had never been at. One number.
  const BASE = SIZE;
  const zoom = (to: 'in' | 'out' | 'own'): { at: number; end: 'small' | 'large' | 'own' | '' } => {
    const want = to === 'own' ? STEPS.indexOf(1) : stepAt + (to === 'in' ? 1 : -1);
    const next = Math.min(STEPS.length - 1, Math.max(0, want));
    const at = Math.round(STEPS[next]! * 100);
    if (next === stepAt) return { at, end: next === 0 ? 'small' : next === STEPS.length - 1 ? 'large' : 'own' };
    stepAt = next;
    term.options.fontSize = Math.round(BASE * STEPS[stepAt]! * 10) / 10;
    return { at, end: '' };
  };

  return {
    ready,
    write: (bytes, done) => term.write(bytes, done),
    zoom,
    zoomAt: () => Math.round(STEPS[stepAt]! * 100),
    // Put at a size rather than stepped to one, so a tab can open at the size he made the default. It is
    // the nearest real step and never a size between them: the steps are what Ctrl and nought measures
    // from, and a terminal sitting between two of them would never come back to its own size.
    zoomSet: (at: number) => {
      let near = STEPS.indexOf(1);
      for (let i = 0; i < STEPS.length; i++) {
        if (Math.abs(STEPS[i]! * 100 - at) < Math.abs(STEPS[near]! * 100 - at)) near = i;
      }
      if (near === stepAt) return;
      stepAt = near;
      term.options.fontSize = Math.round(BASE * STEPS[stepAt]! * 10) / 10;
    },
    working: (on) => {
      if (on === workingOn) return;
      workingOn = on;
      // The terminal's own cursor is hidden while Berth's mark stands in its place, so the two are never
      // drawn over each other, and it comes back the moment the box is waiting for him again.
      term.options.cursorStyle = on ? 'bar' : 'block';
      if (on) placeWorking();
      else dropWorking();
    },
    // A line of Berth's own always starts a line of its own: a box's output rarely ends at a line's end.
    lift: () => {
      const b = term.buffer.active;
      // Only the plain screen: a full-screen program on the other one draws where it means to, and is left alone.
      if (b.type !== 'normal' || b.cursorY <= 0) return 0;
      const up = b.cursorY;
      const x = b.cursorX;
      // To the foot of the screen, one new line for each row above the cursor's (each pushes the top row into the
      // scrollback, as a box's own output does), then back to the cursor's row, which is now the first.
      // Where the screen stood before and after, written down for the probes: the lift is one write, and what
      // it did is only known once that write has been drawn.
      const was = { base: b.baseY, view: b.viewportY, y: b.cursorY, rows: term.rows };
      term.write(`\x1b[${term.rows};1H${'\n'.repeat(up)}\x1b[1;${x + 1}H`, () => {
        const a = term.buffer.active;
        document.documentElement.dataset['liftSaw'] = JSON.stringify({ was, now: { base: a.baseY, view: a.viewportY, y: a.cursorY } });
      });
      return up;
    },
    note: (text) => term.write(`${term.buffer.active.cursorX > 0 ? '\r\n' : ''}\x1b[2m${inert(text).replace(/[\r\n\t]+/g, ' ')}\x1b[0m\r\n`),
    words: (text) => term.write(inert(text)),
    size: () => ({ cols: term.cols, rows: term.rows }),
    fit,
    focus: () => term.focus(),
    held: () => term.buffer.active.length,
    text: () => {
      const b = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
      return lines.join('\n').replace(/\n+$/, '');
    },
    links: (row) => addresses(row).map((a) => a.text),
    spot: (text) => {
      const b = term.buffer.active;
      const c = cell();
      const screen = host.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!c || !screen) return null;
      for (let row = 0; row < term.rows; row++) {
        const col = (b.getLine(b.viewportY + row)?.translateToString(true) ?? '').indexOf(text);
        if (col >= 0) return { x: Math.round(screen.left + (col + 1.5) * c.w), y: Math.round(screen.top + (row + 0.5) * c.h), hand: !!host.querySelector('.xterm-cursor-pointer') };
      }
      // Not on screen: it may be above or below what is in view, because the terminal stays where it was
      // put rather than jumping about. The words are looked for in the whole of what the terminal holds and
      // brought into view, so that asking where something is drawn answers about the thing and not about
      // where the view happened to be standing.
      for (let i = 0; i < b.length; i++) {
        if ((b.getLine(i)?.translateToString(true) ?? '').indexOf(text) < 0) continue;
        term.scrollToLine(Math.max(0, Math.min(i, b.length - term.rows)));
        return null; // in view at the next frame; whoever asked looks again
      }
      return null;
    },
    hasSelection: () => term.hasSelection(),
    unselect: () => {
      if (!term.hasSelection()) return false;
      term.clearSelection();
      return true;
    },
    selection: () => term.getSelection(),
    clear: () => {
      // Everything, not only the screen: a terminal cleared with its scrollback still behind it is one he
      // would scroll up into and find the thing he asked to be rid of. The line he is standing on stays,
      // because that is his prompt. The terminal is not reset: a reset would put back the modes the box
      // asked for, and one of those is the bracketed paste a protected paste depends on.
      term.clear();
    },
    lineAt: (row) => {
      const b = term.buffer.active;
      return row < 0 || row >= b.length ? '' : (b.getLine(row)?.translateToString(true) ?? '');
    },
    blockPressed: (what) => {
      const press = rightAt?.press;
      if (!press) return false;
      press(what);
      return true;
    },
    rightPress: () => (rightAt === null ? null : { at: rightAt.at, menu: rightAt.menu, onBlock: rightAt.onBlock }),
    // Nothing to look for is not a search with no results: it is no search, so the marks come off and the
    // count says nothing rather than nought of nought, which reads as "it is not there".
    find: (what: string, way: 'next' | 'back') => {
      if (what === '') { search.clearDecorations(); foundAt = -1; foundOf = 0; return { found: false, at: -1, of: 0 }; }
      const opts = { decorations: FOUND, caseSensitive: false, regex: false, wholeWord: false };
      const found = way === 'next' ? search.findNext(what, opts) : search.findPrevious(what, opts);
      return { found, at: foundAt, of: foundOf };
    },
    findOff: () => {
      search.clearDecorations();
      term.clearSelection();
      foundAt = -1;
      foundOf = 0;
    },
    bracketedPaste: () => term.modes.bracketedPasteMode,
    drawnBy: () => drawnBy,
    promptPaint: () => ({ ...paint }),
    // The palette the slots point into, so a probe can hold that a slot really drew in the box's own
    // colour rather than in one this code made up on the spot.
    theme: { ...THEME },
    // Which rows are on screen, so a probe can hold that the colouring reaches the last of them.
    viewport: () => {
      const b = term.buffer.active;
      return { top: b.viewportY, bottom: Math.min(b.length - 1, b.viewportY + term.rows - 1) };
    },
    colourRules: (text: string) => {
      if (text.trim() === '') {
        noRules();
        return;
      }
      syntax = readDefinition(text);
      forgetPaint();
      repaint();
    },
    nowPainted: () => {
      if (syntax === null) return [];
      const b = term.buffer.active;
      const top = b.viewportY;
      const bottom = Math.min(b.length - 1, top + term.rows - 1);
      const out: { row: number; from: number; to: number; slot: Slot; text: string; ink: string; fill: string | null }[] = [];
      for (let row = top; row <= bottom; row++) {
        const was = painted.get(row);
        const line = b.getLine(row);
        if (!was || !line) continue;
        const text = line.translateToString(true);
        for (const one of was.asked) out.push({ row, from: one.from, to: one.to, slot: one.slot, text: text.slice(one.from, one.to), ink: one.ink, fill: one.fill });
      }
      return out;
    },
    takeAll: () => {
      term.selectAll();
      return term.getSelection();
    },
    blockAt: (row, width, colour, press) => {
      // A marker follows its row as the terminal scrolls, which is what makes a decoration stay with the
      // command it belongs to rather than with a place on the screen.
      const b = term.buffer.active;
      const at = row - b.baseY;
      if (at < -b.length || at > term.rows) return null;
      const marker = term.registerMarker(at - b.cursorY);
      if (!marker) return null;
      // Two things are drawn: the prompt in the box's colour, which is what tells a prompt from output, and
      // a hairline above it, which is where one command ends and the next begins.
      // The box's own colours come first (his decision, 2026-11-21: the prompt's colour comes from the box,
      // not from Berth). Berth's paint covers every cell of the prompt's row, so a PS1 with colours in it was
      // washed flat by it and a colour he set on the box looked like a colour that did nothing. The row is
      // read before anything is drawn: where the box coloured the prompt itself, only the hairline is drawn
      // and his own colours are left exactly as they arrived.
      const boxColoured = boxColouredPrompt(b.getLine(row), Math.min(width, term.cols));
      if (boxColoured) paint.left++;
      else paint.painted++;
      const text = boxColoured ? null : term.registerDecoration({ marker, x: 0, width: Math.max(1, Math.min(width, term.cols)), height: 1, foregroundColor: colour });
      text?.onRender((el) => el.classList.add('berth-prompt'));
      const rule = term.registerDecoration({ marker, x: 0, width: term.cols, height: 1, layer: 'bottom' });
      rule?.onRender((el) => {
        el.classList.add('berth-block-line');
        el.style.setProperty('--block-hue', colour);
      });
      // And the one press that copies what this command printed. It sits at the right-hand end of the
      // prompt's own row, where a prompt almost never reaches, and it is the only part of a block a pointer
      // can touch at all: everything else is drawn under the text and lets presses through to it.
      const hand = term.registerDecoration({ marker, anchor: 'right', x: 0, width: 2, height: 1 });
      hand?.onRender((el) => {
        if (el.dataset['berth'] === 'copy') return;
        el.dataset['berth'] = 'copy';
        el.classList.add('berth-block-copy');
        el.title = 'Copy what this command printed. Hold Shift to save it as a file';
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', 'Copy what this command printed, or hold Shift to save it as a file');
        el.addEventListener('mousedown', (ev) => ev.stopPropagation()); // a press here is not a selection
        blockOfMark.set(el, press);
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          press(ev.shiftKey ? 'output-to-file' : 'output');
        });
      });
      return {
        off: () => {
          text?.dispose();
          rule?.dispose();
          hand?.dispose();
          marker.dispose();
        },
        // Where this block's own line is now, as the terminal keeps it. -1 once the line has gone.
        rowNow: () => (marker.isDisposed ? -1 : marker.line),
      };
    },
    whole: () => {
      const b = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
      return lines.join('\n').replace(/\s+$/, '');
    },
    outputAfter: (row, until) => {
      const b = term.buffer.active;
      const lines: string[] = [];
      for (let i = row + 1; i < Math.min(until, b.length); i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
      return lines.join('\n').replace(/\s+$/, '');
    },
    rows: () => term.buffer.active.length,
    since: (row) => {
      const b = term.buffer.active;
      const cursor = b.baseY + b.cursorY;
      // Never more than a screenful and a bit in one go: a box that printed a hundred thousand lines while
      // the window was busy is not a reason for the window to read a hundred thousand lines now.
      const from = Math.max(0, Math.min(row, cursor), cursor - 400);
      const lines: { text: string; atCursor: boolean }[] = [];
      for (let i = from; i <= cursor; i++) lines.push({ text: b.getLine(i)?.translateToString(true) ?? '', atCursor: i === cursor });
      return { lines, next: cursor };
    },
  };
}
