// Fails if any page asks for a glyph the app does not have.
//
// A <Glyph name="..."> whose name is not in the set draws nothing at all. It fails silently: the dialog
// still opens, the line still reads, and the place a mark should be is simply empty. Nobody notices until
// someone looks at a picture, which is how the F7 dialog reached a screenshot on 2026-12-19 with three
// file names and no marks beside them, from a `file` glyph this app has never had.
//
// The runtime probe that already checks glyphs covers the file pane and its menus. It cannot cover a
// dialog nobody opened on that run, and it cannot cover a page that is only drawn on one kind of fault.
// This one reads the source instead, so every name in the app is checked on every run whether or not
// anything drew it.
//
// Written after a first version of this sweep, run by hand, reported eight invented names of which seven
// were its own pattern failing to see camelCase. A check that cries wolf is the same fault as one that
// cannot fail: both are believed exactly once.

import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const GLYPHS = 'src/ui/glyphs.tsx';

const files = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

const set = await readFile(GLYPHS, 'utf8');
// The keys of the glyph record: two spaces in, a name, a colon. Names are camelCase as often as not.
const have = new Set([...set.matchAll(/^ {2}([A-Za-z][A-Za-z0-9-]*)\s*:/gm)].map((m) => m[1]));
if (have.size < 20) {
  console.error(`glyphs: only ${have.size} names found in ${GLYPHS}. The pattern is wrong, not the app.`);
  process.exit(1);
}

let bad = 0;
for (const f of files) {
  if (f === GLYPHS) continue;
  const text = await readFile(f, 'utf8');
  for (const m of text.matchAll(/<Glyph\s+name="([^"]+)"/g)) {
    if (!have.has(m[1])) {
      console.error(`glyphs: ${f} asks for "${m[1]}", which this app does not have`);
      bad++;
    }
  }
}

if (bad > 0) {
  console.error(`glyphs: ${bad} glyph ${bad === 1 ? 'name is' : 'names are'} invented. Use one of the ${have.size} the app has, or add it to ${GLYPHS}.`);
  process.exit(1);
}
console.log(`glyphs: ${have.size} in the set, every name asked for in ${files.length} files is one of them`);
