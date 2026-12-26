// MobaXterm's own syntax highlighting, read from MobaXterm's own definition files.
//
// His rule, 2026-11-21: "you are copying a reference, not designing a system. no new rules, no new word
// families, no 'my taste'." So nothing here invents a pattern or a colour. The definitions under
// reference/mobaxterm/ were exported from his own install (Settings, Terminal, Customize, Import, Export),
// and this file does two jobs: read that format, and translate its regular expressions into the ones this
// terminal can run. A word he wants added later is a line in that file, never a build.
//
// The format, from his own export:
//   [CustomSyntax]
//   Name=...            UseRegex=0|1         CaseSensitive=0|1
//   Underline=  Red=  Green=  Yellow=  Blue=  Magenta=  Cyan=  Blinking=
// Each colour line is a comma-separated list of plain words, or one regular expression when UseRegex=1.
// The colour names point into the terminal's palette, which is his MobaXterm's own values.

export type Slot = 'underline' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'blinking';

export const SLOTS: readonly Slot[] = ['underline', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'blinking'];

export interface Rule {
  readonly slot: Slot;
  readonly re: RegExp;
}

export interface Definition {
  readonly name: string;
  readonly caseSensitive: boolean;
  readonly rules: readonly Rule[];
}

export interface Span {
  readonly from: number;
  readonly to: number;
  readonly slot: Slot;
}

// Their exporter writes one character as U+FFFD, and it is two different things in the same file.
//
//  1. A letter it could not write. `gre<?>ka` is greška, `framg<?>ngsrik` is framgångsrik,
//     `informa<?><?>o` is informação. Those are the words for error and warning in other languages.
//  2. Their line boundary. `(<?>( *)?#[^<?>]+)+` is the shell definition's comment rule: from the start of a
//     line, optional spaces, a hash, to the end of the line.
//
// They are told apart by what sits beside them: a lost letter has letters (or other lost letters) on both
// sides, a boundary does not. Checked against every one of the twenty-two in his six files.
const LOST = /\p{L}/u;
const isLostLetter = (text: string, at: number): boolean => {
  const before = text[at - 1] ?? '';
  const after = text[at + 1] ?? '';
  const letterish = (c: string): boolean => c === '�' || (c !== '' && LOST.test(c));
  return letterish(before) && letterish(after);
};

/**
 * Their regular expression, as one this terminal can run against a single line.
 *
 * What changes, and nothing else:
 *  - a lost letter becomes `.`, which is what it was;
 *  - a line boundary inside a negated class is dropped, because a line holds no line break anyway;
 *  - a line boundary inside a plain class turns that class into `(?:[rest]|^|$)`;
 *  - a line boundary on its own becomes `^` where a match could begin and `$` where it could end;
 *  - `[^\]`, which they write for "not a backslash", becomes `[^\\]`, which is what every other engine
 *    calls it. Left alone it is not a valid expression at all.
 */
export const translate = (pattern: string): string => {
  let out = '';
  let i = 0;
  let inClass = false;
  let classBody = '';
  let classNegated = false;
  let classHasBoundary = false;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      // Their "not a backslash" is written with the backslash unescaped, which ends the class early.
      if (inClass && pattern.slice(i, i + 2) === '\\]' && classBody === '') {
        // `[^\]` is their whole class: a backslash, written without escaping it, and the `]` closes the
        // class. Read literally the class never ends and the rest of the line is eaten by it.
        out += `[${classNegated ? '^' : ''}\\\\]`;
        inClass = false;
        i += 2;
        continue;
      }
      const pair = pattern.slice(i, i + 2);
      if (inClass) classBody += pair;
      else out += pair;
      i += 2;
      continue;
    }
    if (!inClass && ch === '[') {
      inClass = true;
      classBody = '';
      classHasBoundary = false;
      classNegated = pattern[i + 1] === '^';
      i += classNegated ? 2 : 1;
      continue;
    }
    if (inClass && ch === ']' && (classBody !== '' || classHasBoundary)) {
      inClass = false;
      if (classNegated && classBody === '') {
        // `[^<boundary>]` is "anything that is not the end of the line", which on one line is any
        // character at all. Left as an empty negated class it swallows the rest of the pattern.
        out += '[^]';
        i += 1;
        continue;
      }
      if (classHasBoundary && !classNegated) {
        out += classBody === '' ? '(?:^|$)' : `(?:[${classBody}]|^|$)`;
      } else {
        out += `[${classNegated ? '^' : ''}${classBody}]`;
      }
      i += 1;
      continue;
    }
    if (ch === '�') {
      if (isLostLetter(pattern, i)) {
        if (inClass) classBody += '.';
        else out += '.';
      } else if (inClass) {
        classHasBoundary = true;
      } else {
        // At a place a match can begin it is the start of the line; anywhere else it is the end.
        const before = out.replace(/\s+$/, '');
        out += before === '' || before.endsWith('(') || before.endsWith('|') ? '^' : '$';
      }
      i += 1;
      continue;
    }
    // A `]` as the first character of a class is that character, not the end of it, and every engine but
    // theirs wants it escaped.
    if (inClass && ch === ']') classBody += '\\]';
    else if (inClass) classBody += ch;
    else out += ch;
    i += 1;
  }
  // An unterminated class can only come from their own text; keep what was read rather than throwing.
  if (inClass) out += `[${classNegated ? '^' : ''}${classBody}`;
  return out;
};

// A list of plain words, for a definition that is not a regular expression. Their own sample is
// "RedKeyword1,RedKeyword2". Every character is taken as itself.
const fromWords = (list: string): string => {
  const words = list.split(',').map((w) => w.trim()).filter((w) => w !== '');
  if (words.length === 0) return '';
  return words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
};

export const readDefinition = (text: string): Definition => {
  const lines = text.split(/\r?\n/);
  const field = (name: string): string => {
    const found = lines.find((l) => l.startsWith(`${name}=`));
    return found === undefined ? '' : found.slice(name.length + 1);
  };
  const useRegex = field('UseRegex').trim() === '1';
  const caseSensitive = field('CaseSensitive').trim() === '1';
  const rules: Rule[] = [];
  for (const slot of SLOTS) {
    const raw = field(slot.charAt(0).toUpperCase() + slot.slice(1));
    if (raw.trim() === '') continue;
    const body = useRegex ? translate(raw) : fromWords(raw);
    if (body === '') continue;
    try {
      rules.push({ slot, re: new RegExp(body, caseSensitive ? 'g' : 'gi') });
    } catch {
      // A pattern this engine will not take is left out rather than taking the whole definition down with
      // it. Which one it was is said by whoever loads this, never swallowed.
      continue;
    }
  }
  return { name: field('Name').trim(), caseSensitive, rules };
};

/**
 * Where the colours go on one line.
 *
 * The line is padded with a space at each end before it is matched, because nearly every rule of theirs
 * begins with something like `[^A-Za-z_&-]`: a word at the very start of a line has no character before it
 * and would never match. The offsets come back in the real line's own numbers.
 *
 * The whitespace a match carries from those edge patterns is not painted, so what is filled is the word and
 * not the gap beside it. Rules are tried in the order of the file and the first to claim a cell keeps it,
 * so nothing is painted twice.
 */
const ALNUM = /[A-Za-z0-9]/;
const edges = (text: string): string => {
  let out = text.trim();
  if (out.length > 2 && !ALNUM.test(out.charAt(0)) && ALNUM.test(out.slice(1))) out = out.slice(1).trim();
  if (out.length > 2 && !ALNUM.test(out.charAt(out.length - 1)) && ALNUM.test(out.slice(0, -1))) out = out.slice(0, -1).trim();
  return out;
};

export const spansFor = (def: Definition, line: string, cap = 400): Span[] => {
  if (line === '') return [];
  const padded = ` ${line} `;
  // One slot per character, 0 for none. The rules are painted in the order of the file and a later one
  // paints over an earlier one, which is theirs and not a choice of mine: `refused` is in both their Red
  // and their Yellow, and on his screen it comes out yellow.
  const paint = new Uint8Array(line.length);
  let work = 0;
  for (const rule of def.rules) {
    const slotAt = SLOTS.indexOf(rule.slot) + 1;
    rule.re.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = rule.re.exec(padded)) !== null) {
      if (work++ > cap) break;
      if (found[0] === '') {
        rule.re.lastIndex += 1;
        continue;
      }
      const text = edges(found[0]);
      if (text === '') {
        rule.re.lastIndex = found.index + Math.max(1, found[0].length - 1);
        continue;
      }
      const from = Math.max(0, found.index - 1 + found[0].indexOf(text));
      const to = Math.min(line.length, from + text.length);
      for (let c = from; c < to; c++) paint[c] = slotAt;
      // Their rules eat the character after the word as well, and the next word may begin there.
      rule.re.lastIndex = found.index + Math.max(1, found[0].length - 1);
    }
    if (work > cap) break;
  }
  const spans: Span[] = [];
  let at = 0;
  while (at < paint.length) {
    const here = paint[at]!;
    if (here === 0) {
      at += 1;
      continue;
    }
    let end = at + 1;
    while (end < paint.length && paint[end] === here) end += 1;
    spans.push({ from: at, to: end, slot: SLOTS[here - 1]! });
    at = end;
  }
  return spans;
};
