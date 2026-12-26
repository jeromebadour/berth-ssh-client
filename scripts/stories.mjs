// Fails if a line the window says about what happened is a story instead of a verdict.
//
// His words, 2026-12-06 and again 2026-12-21: "The story telling lines is sitll there". The footer said
// "That file came from here, so nothing was sent", the status line said "Every tab opens like this one now:
// list 100%, terminal 100%", and the bar over the terminal said three sentences about a link that had gone.
// Each kind was cut by hand once before (2026-11-26, the copy lines; 2026-12-04, the trash pass) and came
// back in a line written later, because nothing but a reader stood in the way.
//
// What it reads: every string the status line is given (says), every string put on the file pane's footer
// (said), the reasons a transfer, a delete or a name can fail (the *_WHY tables), the replies of the password
// change and the words of the bar over the terminal. A part filled in at run time (a name, a count) is one
// word. The source is read by a scanner that knows strings, templates, comments and regular expressions,
// because TypeScript 7 has no parser to call from here and a plain pattern would read a "says(" in a comment
// and miss the second answer of a ternary.
//
// The rule is the one written over the copy lines: the verdict, then the cause in a few words. Too many words,
// a second sentence, or a "so" / "because" that explains itself is a story.

import { readFile } from 'node:fs/promises';

const MOST = 7;
const FILES = ['src/main/main.ts', 'src/tab/files.ts', 'src/main/gate.ts', 'src/tab/states.ts'];

// The source as tokens: strings (their text, with each ${...} as X), and everything else one character at a
// time, comments dropped.
function tokens(src) {
  const out = [];
  let i = 0;
  let prev = ''; // the last significant character outside strings, to tell a regex from a division
  const str = (q) => {
    let t = '';
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        t += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < src.length && depth > 0) {
          const c = src[i];
          if (c === "'" || c === '"' || c === '`') {
            str(c);
            continue;
          }
          if (c === '{') depth++;
          else if (c === '}') depth--;
          i++;
        }
        t += 'X';
        continue;
      }
      t += src[i];
      i++;
    }
    i++;
    return t;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const at = i;
      out.push({ kind: 'str', text: str(c), at });
      prev = 'a';
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // A regular expression: skipped whole, classes and escapes included.
      i++;
      let inClass = false;
      while (i < src.length && (src[i] !== '/' || inClass)) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      i++;
      while (/[a-z]/.test(src[i] ?? '')) i++;
      prev = 'a';
      continue;
    }
    if (/\s/.test(c)) {
      // Kept as one token, so two words either side of it are never read as one.
      if (out.length > 0 && out[out.length - 1].kind !== 'sp') out.push({ kind: 'sp', text: ' ', at: i });
    } else {
      out.push({ kind: 'ch', text: c, at: i });
      prev = c;
    }
    i++;
  }
  return out;
}

// The word made of the characters starting at token k, if it is one.
function wordAt(tk, k) {
  let w = '';
  while (k < tk.length && tk[k].kind === 'ch' && /[A-Za-z0-9_$]/.test(tk[k].text)) w += tk[k++].text;
  return { w, next: k };
}

// The strings from token k up to where the expression ends: a closing bracket that was never opened, or, at
// depth 0, one of the stop characters.
function stringsUntil(tk, k, stops) {
  const got = [];
  let depth = 0;
  for (; k < tk.length; k++) {
    const t = tk[k];
    if (t.kind === 'str') {
      got.push(t);
      continue;
    }
    if (t.kind === 'sp') continue;
    if ('([{'.includes(t.text)) depth++;
    else if (')]}'.includes(t.text)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && stops.includes(t.text)) break;
  }
  return got;
}

const found = [];
for (const f of FILES) {
  const src = await readFile(f, 'utf8');
  const lineOf = (at) => src.slice(0, at).split('\n').length;
  const tk = tokens(src);
  for (let k = 0; k < tk.length; k++) {
    const before = k > 0 && tk[k - 1].kind === 'ch' ? tk[k - 1].text : '';
    let b = k - 1;
    while (b >= 0 && tk[b].kind === 'sp') b--;
    const dotBefore = b >= 0 && tk[b].text === '.';
    if (/[A-Za-z0-9_$]/.test(before)) continue; // the middle of a longer word
    const { w, next } = wordAt(tk, k);
    if (w === '') continue;
    const take = (list, what) => {
      for (const t of list) found.push({ f, line: lineOf(t.at), what, w: t.text });
    };
    let n2 = next;
    while (tk[n2]?.kind === 'sp') n2++;
    const at = tk[n2];
    const after = (j) => {
      while (tk[j]?.kind === 'sp') j++;
      return j;
    };
    if (w === 'says' && at?.text === '(' && !dotBefore) take(stringsUntil(tk, n2 + 1, [',']), 'says');
    else if ((w === 'said' || w === 'mobaDone') && at?.text === '=' && tk[n2 + 1]?.text !== '=') take(stringsUntil(tk, n2 + 1, [';', ',']), w);
    else if (/_WHY$/.test(w)) {
      // const X_WHY: Record<string, string> = { ... }: its values, which are every string in it.
      let j = next;
      while (j < tk.length && tk[j].text !== '{' && tk[j].text !== ';') j++;
      let e = j - 1;
      while (e >= 0 && tk[e].kind === 'sp') e--;
      if (tk[j]?.text === '{' && tk[e]?.text === '=') take(stringsUntil(tk, j + 1, []), w);
    } else if ((f.endsWith('gate.ts') || f.endsWith('states.ts')) && ['said', 'rest', 'aside'].includes(w) && at?.text === ':') {
      take(stringsUntil(tk, n2 + 1, [',']), w);
    }
  }
}

// A reading that finds little passes everything: the same as no check.
if (found.length < 120) {
  console.error(`stories: only ${found.length} lines found. The reading is wrong, not the app.`);
  process.exit(1);
}
if (process.argv.includes('--list')) for (const x of found) console.log(`${x.f}:${x.line} ${x.what} "${x.w}"`);

let bad = 0;
for (const { f, line, what, w } of found) {
  const t = w.trim();
  if (t === '') continue;
  const n = t.split(/\s+/).length;
  const why = n > MOST ? `${n} words` : /\.\s+\S/.test(t) ? 'two sentences' : /\b(so|because)\b/i.test(t) ? 'explains itself' : '';
  if (why !== '') {
    console.error(`stories: ${f}:${line} (${what}) ${why}: "${t}"`);
    bad++;
  }
}
if (bad > 0) {
  console.error(`stories: ${bad} ${bad === 1 ? 'line is a story' : 'lines are stories'}. Say the verdict, then the cause in a few words.`);
  process.exit(1);
}
console.log(`stories: ${found.length} lines the window says, each a verdict of at most ${MOST} words`);
