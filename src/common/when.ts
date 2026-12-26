// How a time is said, in one place, because the dialog that asks about replacing a file and the list of files
// both say it and they must not drift apart (BUILD-RULES 2.13: reuse, never reinvent).
//
// Near times are said as distances, because that is how a person thinks about a file they touched today, and
// old ones by their date, because "213 days ago" is a number nobody converts.
export function whenAs(seconds: number): string {
  const ago = Date.now() / 1000 - seconds;
  if (ago < 90) return 'a moment ago';
  if (ago < 5400) return `${Math.round(ago / 60)} minutes ago`;
  if (ago < 36 * 3600) return `${Math.round(ago / 3600)} hours ago`;
  if (ago < 30 * 86400) return `${Math.round(ago / 86400)} days ago`;
  return day(new Date(seconds * 1000));
}

// The same moment, written the way the app this replaces writes it: the whole date and the time, on every
// row, 2026-07-28 13:57. It used to give today's files their time alone and the rest a two-digit year, and
// he could not read a column of them at a glance: "from one look i can tell the date + size + folder name"
// is what he said about his own, beside ours. Every row the same shape is what makes a column readable.
// withTime: the clock after the date. He can turn it off from the Modified head's own menu, because on a
// list of files changed days apart the hour is noise and the date is the whole of what he is reading.
export function whenShort(seconds: number, withTime = true): string {
  if (seconds <= 0) return '';
  const at = new Date(seconds * 1000);
  return withTime ? `${day(at)} ${two(at.getHours())}:${two(at.getMinutes())}` : day(at);
}

// Every time this app draws is the time on his own clock (section 1 of the details: shown in the PC's zone,
// stored in UTC, 24-hour). So these are built from the parts of a date as this PC reads them and never from
// its ISO form, which is UTC: a file changed at 09:30 in Istanbul said 06:30, and one changed just after
// midnight said yesterday's date beside today's own "today".
const two = (n: number): string => String(n).padStart(2, '0');
const day = (at: Date): string => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
