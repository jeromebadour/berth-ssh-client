import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxColouredPrompt, type PromptLine } from '../src/tab/prompt-paint';

// A row as the terminal holds it: one cell per character, each saying whether the box set a colour on it.
const rowOf = (text: string, coloured: (i: number) => boolean): PromptLine => ({
  getCell: (i) => (i >= text.length ? undefined : { getChars: () => text[i] ?? '', isFgDefault: () => !coloured(i) }),
});

test('a prompt the box left plain is Berth’s to paint', () => {
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ', () => false), 12), false);
});

test('a prompt the box coloured is left exactly as it arrived', () => {
  // PS1 with colours in it: the user is in one colour, the host in another, the rest plain.
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ', (i) => i < 4), 12), true);
  // And one coloured character anywhere in it is enough, because the paint covers the whole row.
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ', (i) => i === 9), 12), true);
});

test('a space carries a colour and says nothing: a prompt of plain words is still Berth’s', () => {
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ', (i) => (text => text[i] === ' ')('root@box:~# ')), 12), false);
});

test('only the prompt is read, not the row beyond it', () => {
  // The box coloured what it printed after the prompt; the prompt itself is plain.
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ls --color', (i) => i > 12), 12), false);
  assert.equal(boxColouredPrompt(rowOf('root@box:~# ls --color', (i) => i > 12), 22), true);
});

test('a row the terminal no longer holds is not read as coloured', () => {
  assert.equal(boxColouredPrompt(undefined, 40), false);
});
