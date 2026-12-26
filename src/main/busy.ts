// What main was doing when it was late (2026-12-22). The meter has said for a month that main runs late, up to
// 5.3 s in one session on his machine, and never what it was doing then; a guess at the cause is not a cause.
// This only records: every message from a view, every burst of output from an engine or the key process, and
// every garbage collection, with when it ran and for how long. When the meter finds main late, it asks here
// what overlapped the wait and writes that beside its own line. Nothing here changes what main does.

export interface Spent {
  what: string;
  at: number; // performance.now() when it started
  ms: number;
}

const KEEP = 256; // the last this many things main did that took any time at all
const WORTH = 2; // anything shorter is not what made a 50 ms budget break

export class Busy {
  private ring: Spent[] = [];
  private next = 0;

  // Runs `work` now, as it would have run anyway, and writes down how long it took.
  time<T>(what: string, work: () => T): T {
    const at = performance.now();
    try {
      return work();
    } finally {
      const ms = performance.now() - at;
      if (ms >= WORTH) this.note({ what, at, ms });
    }
  }

  note(s: Spent): void {
    if (this.ring.length < KEEP) this.ring.push(s);
    else this.ring[this.next] = s;
    this.next = (this.next + 1) % KEEP;
  }

  // What overlapped the window main was late in, the longest first, and how much of the wait none of it
  // covers: that part is time main spent on something not timed here (its own timers, Electron's own work)
  // or not running at all (the machine asleep or starved).
  explain(from: number, to: number): string {
    const inside = this.ring
      .filter((s) => s.at < to && s.at + s.ms > from)
      .map((s) => ({ ...s, ms: Math.min(s.at + s.ms, to) - Math.max(s.at, from) }))
      .sort((a, b) => b.ms - a.ms);
    const total = Math.max(0, to - from);
    const covered = Math.min(total, inside.reduce((n, s) => n + s.ms, 0));
    const named = inside.slice(0, 3).map((s) => `${s.what} ${Math.round(s.ms)} ms`);
    const rest = Math.round(total - covered);
    if (named.length === 0) return `nothing Berth timed ran then (${rest} ms)`;
    return `${named.join(', ')}${inside.length > 3 ? ` and ${inside.length - 3} more` : ''}; not timed: ${rest} ms`;
  }
}

export const busy = new Busy();

// A message's own name for what it asks, kept only when it is a plain short word: the label is written to his
// log, and a view must not be able to write anything else there.
export function asksFor(args: unknown[]): string {
  const op = (args[0] as { op?: unknown } | null)?.op;
  return typeof op === 'string' && /^[A-Za-z]{1,24}$/.test(op) ? ` ${op}` : '';
}
