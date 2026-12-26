// What a tab draws around its terminal, as the approved pictures show it: the stages while it opens, the one
// folded line of what the box said at sign-in, and the amber bar when the link goes quiet or is gone.
// Every word here is Berth's. The box's own words appear only inside the terminal, through term.words.
import { render } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { TabInfo } from '../common/ipc';
import { bar, folded, stages, type Folded, type Stage } from './states';

export interface Chrome {
  info: TabInfo | null;
  since: Record<string, number>; // when this window first saw each phase
  endedAt: number; // when it saw the link end
  againIn: number; // when a new session opens, 0 when none is coming
  slowAfterMs?: number; // how long an open may take before the stages are drawn; the lab moves it to 0
  signIn: Folded | null; // the box's sign-in text, folded
  signInOpen: boolean;
  onReconnect(): void;
  onCancel(): void;
  onOpenSignIn(open: boolean): void;
}

function Mark({ mark }: { mark: Stage['mark'] }) {
  if (mark === 'done') {
    return (
      <svg class="mark done" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 8.5 6.4 12 13 4.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    );
  }
  if (mark === 'now') {
    return (
      <svg class="mark now" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="20 14" stroke-linecap="round" />
      </svg>
    );
  }
  return (
    <svg class="mark waiting" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" fill="currentColor" />
    </svg>
  );
}

// How long an open may take before Berth says anything about it. A tab on one of his own boxes is up well
// inside this, so the usual open shows nothing at all.
export const SLOW_OPEN_MS = 1500;

function Opening({ info, since }: { info: TabInfo; since: Record<string, number> }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const t = setInterval(() => redraw((n) => n + 1), 100);
    return () => clearInterval(t);
  }, []);
  const rows = stages(info, since, performance.now());
  return (
    <div class="opening">
      <h1>
        <svg class="mark now" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="4" fill="currentColor" />
        </svg>
        Opening {info.box?.name}
        {info.box?.place ? `, ${info.box.place}` : ''}
      </h1>
      <ul>
        {rows.map((s) => (
          <li key={s.key} data-mark={s.mark}>
            <Mark mark={s.mark} />
            <span class="said">{s.said}</span>
            <span class="aside">{s.aside}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SignIn({ box, said, open, onOpen }: { box: string; said: Folded; open: boolean; onOpen: (open: boolean) => void }) {
  return (
    <button type="button" class="signin" id="signin" aria-expanded={open} onClick={() => onOpen(!open)}>
      <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 3.5h11v7.5h-6.2L4 14v-3H2.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
      </svg>
      <span class="said">
        {box} said {said.lines} {said.lines === 1 ? 'line' : 'lines'} at sign-in
      </span>
      {said.notice === '' ? null : <span class="notice">*** {said.notice} ***</span>}
      <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true">
        <path d={open ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  );
}

function Quiet({ said, rest, aside, onReconnect }: { said: string; rest: string; aside: string; onReconnect: () => void }) {
  return (
    <div class="bar quiet" id="bar" role="status">
      <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2 13.5v-3m4 3V8m4 5.5V5.5m4 8v-11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      <span class="words">
        <b>{said}</b> {rest}
      </span>
      <span class="aside">{aside}</span>
      <button type="button" id="reconnect" onClick={onReconnect}>
        <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.2 7.2A5.2 5.2 0 1 1 11.6 3.6M13 1.6v3.1h-3.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        Reconnect<kbd>R</kbd>
      </button>
    </div>
  );
}

function Gone({ said, rest, again, onReconnect, onCancel }: { said: string; rest: string; again: boolean; onReconnect: () => void; onCancel: () => void }) {
  return (
    <div class="bar gone" id="bar" role="status">
      <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.2 7.2A5.2 5.2 0 1 1 11.6 3.6M13 1.6v3.1h-3.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span class="words">
        <b>{said}</b> {rest}
      </span>
      <button type="button" id="reconnect" onClick={onReconnect}>
        <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.2 7.2A5.2 5.2 0 1 1 11.6 3.6M13 1.6v3.1h-3.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        {again ? 'Now' : 'Reconnect'}
        <kbd>R</kbd>
      </button>
      {again ? (
        <button type="button" id="cancel" onClick={onCancel}>
          <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          </svg>
          Cancel
        </button>
      ) : null}
    </div>
  );
}

// The one folded line of what the box said at sign-in. It takes a row of its own above the terminal, as the
// approved picture shows, so it never lies over what a box is printing. It appears while the link is signing
// in, before the box is asked for a terminal, so the box is still told one size and only one.
// Whether the box really said anything. Not whether there is something to fold: folding drops blank lines and
// still hands back an object, so a box whose sign-in text is one newline counted as having spoken, kept the
// whole band and told him it had said nothing. One predicate, used by the row and by the mark the stylesheet
// reads, so the two can never disagree about it.
function saidSomething(c: Chrome): boolean {
  return !!c.info?.box && !!c.signIn && c.signIn.lines > 0;
}

function SignInRow(c: Chrome) {
  if (!saidSomething(c)) return null;
  if (!c.info?.box || !c.signIn) return null;
  return <SignIn box={c.info.box.name} said={c.signIn} open={c.signInOpen} onOpen={c.onOpenSignIn} />;
}

// Whether the box is still being opened. Asked by both of the two things drawn below, so that neither can
// decide it differently from the other and show at the same time as the other.
function openingNow(c: Chrome): boolean {
  if (!c.info) return false;
  const l = c.info.link;
  return !!c.info.box && (l.phase === 'connecting' || l.phase === 'key-exchange' || l.phase === 'signing-in' || (l.phase === 'none' && c.info.state !== 'gone'));
}

// The screen drawn over the panes while a box is slow to open. This one is an overlay on purpose: there is
// nothing underneath it worth seeing, and it is centred on the empty tab.
function View(c: Chrome) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const t = setInterval(() => redraw((n) => n + 1), 200);
    return () => clearInterval(t);
  }, []);
  if (!c.info) return null;
  const opening = openingNow(c);
  if (opening) {
    // A box that opens the way his boxes open is open before he has read a word of this, and MobaXterm shows
    // him nothing at all while it opens: the window that said "Connected... Keys agreed... Signing in" every
    // time he started the app was Berth talking about itself (2026-11-21, his: "the random plain text").
    // So the stages wait. They are for the open that is slow or going wrong, which is the only time there is
    // anything to read; until then the status line at the foot says connecting, as MobaXterm's does.
    const first = Object.values(c.since);
    const waited = first.length === 0 ? 0 : performance.now() - Math.min(...first);
    if (waited < (c.slowAfterMs ?? SLOW_OPEN_MS)) return null;
    return <Opening info={c.info} since={c.since} />;
  }
  return null;
}

// The band itself, in its own row above the panes. It marks its slot from here rather than from drawChrome
// because it decides for itself, on its own timer: the link can fall quiet between two draws, and a slot
// marked by whoever drew last would be collapsed over a band that had just appeared.
function LinkBand({ c, slot }: { c: Chrome; slot: HTMLElement }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const t = setInterval(() => redraw((n) => n + 1), 200);
    return () => clearInterval(t);
  }, []);
  const b = !c.info || openingNow(c) ? null : bar(c.info, Date.now(), c.endedAt, c.againIn);
  const band =
    b === null ? null
    : b.kind === 'quiet' ? <Quiet said={b.said} rest={b.rest} aside={b.aside} onReconnect={c.onReconnect} />
    : b.kind === 'gone' ? <Gone said={b.said} rest={b.rest} again={c.againIn > 0} onReconnect={c.onReconnect} onCancel={c.onCancel} />
    : null;
  // Set on every render of this component, the timer's included, so the mark can never be a draw behind what
  // is actually in the slot.
  useLayoutEffect(() => {
    slot.dataset['shown'] = band === null ? 'no' : 'yes';
  });
  return band;
}

export function drawChrome(over: HTMLElement, above: HTMLElement, band: HTMLElement, c: Chrome): void {
  render(<View {...c} />, over);
  render(<LinkBand c={c} slot={band} />, band);
  // Whether the box said anything is said here, in a mark on the slot itself, so the window gives the slot no
  // room at all on a box that signs in quietly. Every one of his own boxes is quiet, so what he saw was a band
  // of empty window above both panes that nothing in the app ever used.
  above.dataset['said'] = saidSomething(c) ? 'yes' : 'no';
  render(<SignInRow {...c} />, above);
}

export { folded };
