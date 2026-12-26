// The meter: the app measures its own promises while it runs, as numbers only.
// It keeps the worst value seen of each. In step 2 these go to the local log and to About; for now they are
// kept in memory and read by the self-test.
//
//   mainDelayMs   how late a timer in main fired (budget 50 ms): main busy means every tab waits
//   viewTaskMs    the longest single busy stretch in any view (budget 100 ms)
//   reactionMs    the longest time from a real click or key to the next painted frame (budget 100 ms)
//   tabSwitchMs   from the click on a tab to that tab's painted frame (budget 100 ms)
//   startMs       from the process starting to the first painted frame (budget 2000 ms)
import { REACTION_KINDS } from '../common/ipc';

export const BUDGET = { mainDelayMs: 50, viewTaskMs: 100, reactionMs: 100, tabSwitchMs: 100, startMs: 2000 } as const;
export type Worst = { -readonly [K in keyof typeof BUDGET]: number };

// Where the slowest reaction's time went, so a slow one is explained and never guessed at.
//   view: 0 is the bar, any other number is that tab.   kind: the event, from the fixed list.
//   waitMs: the page was busy before its handlers ran.   handlerMs: inside the handlers.
//   paintMs: waiting for the next painted frame.
export interface SlowestReaction {
  view: number;
  kind: (typeof REACTION_KINDS)[number];
  waitMs: number;
  handlerMs: number;
  paintMs: number;
}

const TICK_MS = 20;
const SANE_MAX_MS = 10 * 60 * 1000;

// What a session measured about itself, in one line for the local log.
//
// The meter shouts when a promise is broken, and said nothing at all when they were kept, so there was no
// way to look at a week of use and see whether the app was getting slower on his own machine. Pure, and
// apart from the class, so it can be held by a test without an Electron window around it.
export function meterLine(worst: Worst, slowest: SlowestReaction | null): string {
  const said = (['startMs', 'mainDelayMs', 'viewTaskMs', 'reactionMs', 'tabSwitchMs'] as const)
    .map((k) => `${k} ${Math.round(worst[k])}/${BUDGET[k]}`)
    .join(', ');
  const where = slowest
    ? `; slowest reaction: ${slowest.kind} in ${slowest.view === 0 ? 'the window' : `tab ${slowest.view}`}, ${slowest.waitMs} before its handlers, ${slowest.handlerMs} inside them, ${slowest.paintMs} to the painted frame`
    : '';
  return `this session, worst of each against its budget in ms: ${said}${where}`;
}

export class Meter {
  readonly worst: Worst = { mainDelayMs: 0, viewTaskMs: 0, reactionMs: 0, tabSwitchMs: 0, startMs: 0 };
  slowest: SlowestReaction | null = null;
  private expected = 0;
  private switchStarted = new Map<number, number>();
  // What main was doing while it was late (busy.ts), asked only when it was late enough to be felt. Each such
  // freeze is written with that answer, up to a number a session, so his log says why and not only that.
  explain: ((from: number, to: number) => string) | null = null;
  private freezesTold = 0;

  start(): void {
    this.expected = performance.now() + TICK_MS;
    setInterval(() => {
      const now = performance.now();
      const late = now - this.expected;
      this.take('mainDelayMs', late);
      if (late >= FREEZE_MS && this.explain && this.freezesTold < FREEZES_MOST) {
        this.freezesTold++;
        this.said?.('freeze', `main late ${Math.round(late)} ms: ${this.explain(this.expected - TICK_MS, now)}`);
      }
      this.expected = now + TICK_MS;
    }, TICK_MS).unref();
  }

  // Numbers reported by a view. Anything that is not a sane number is ignored: a view is never trusted.
  fromView(n: unknown, view = 0): boolean {
    const v = n as { longTaskMs?: unknown; reactionMs?: unknown; reactionKind?: unknown; reactionWaitMs?: unknown; reactionHandlerMs?: unknown } | null;
    if (!v || !sane(v.longTaskMs) || !sane(v.reactionMs) || !sane(v.reactionWaitMs) || !sane(v.reactionHandlerMs)) return false;
    const kind = REACTION_KINDS[v.reactionKind as number];
    if (!Number.isInteger(v.reactionKind) || kind === undefined) return false;
    this.take('viewTaskMs', v.longTaskMs as number);
    const total = Math.round(v.reactionMs as number);
    if (total > this.worst.reactionMs) {
      const waitMs = Math.round(v.reactionWaitMs as number);
      const handlerMs = Math.round(v.reactionHandlerMs as number);
      this.slowest = { view, kind, waitMs, handlerMs, paintMs: Math.max(0, total - waitMs - handlerMs) };
    }
    this.take('reactionMs', v.reactionMs as number);
    return true;
  }

  firstFrame(): void {
    if (this.worst.startMs === 0) this.worst.startMs = Math.round(process.uptime() * 1000);
  }

  tabSwitchBegins(tabId: number): void {
    this.switchStarted.set(tabId, performance.now());
  }

  tabPainted(tabId: number): void {
    const t0 = this.switchStarted.get(tabId);
    if (t0 === undefined) return;
    this.switchStarted.delete(tabId);
    this.take('tabSwitchMs', performance.now() - t0);
  }

  forget(tabId: number): void {
    this.switchStarted.delete(tabId);
  }

  reset(): void {
    for (const k of Object.keys(this.worst) as (keyof Worst)[]) if (k !== 'startMs') this.worst[k] = 0;
    this.slowest = null;
  }

  // Told when a promise is broken on his own PC, so it reaches the local log instead of living only in a
  // number nobody reads. The first promise of this app is that the window always answers, and a promise
  // whose breaking is never written down is a promise nobody can hold it to.
  said: ((what: string, detail: string) => void) | null = null;
  private toldAt = new Map<keyof Worst, number>();

  private take(key: keyof Worst, ms: number): void {
    const v = Math.max(0, Math.round(ms));
    if (v > this.worst[key]) this.worst[key] = v;
    if (v <= BUDGET[key]) return;
    // One line per budget per ten minutes: a machine having a bad minute writes one line about it, not
    // thousands, and the log stays something a person can read.
    const now = Date.now();
    const last = this.toldAt.get(key) ?? 0;
    if (now - last < OVER_BUDGET_AGAIN_MS) return;
    this.toldAt.set(key, now);
    this.said?.('meter', `${key} reached ${v} ms, over its budget of ${BUDGET[key]} ms`);
  }
}

// Late enough that he feels it, and so worth asking why; and how many of those one session writes down.
export const FREEZE_MS = 150;
const FREEZES_MOST = 40;

// How long before the same broken promise is written down again.
const OVER_BUDGET_AGAIN_MS = 10 * 60 * 1000;

const sane = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= SANE_MAX_MS;
