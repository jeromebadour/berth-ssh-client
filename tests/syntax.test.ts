import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test as anyTest } from 'node:test';
import { readDefinition, spansFor, translate, type Definition } from '../src/tab/syntax';

// MobaXterm's own files are not in the public copy of Berth (they are not ours to publish), so there these
// tests have nothing to read and are skipped. Here they are always present and every one runs.
const HAVE = existsSync('reference/mobaxterm/6-keywords-shell.msyn');
const test = (name: string, fn: () => void): void => { anyTest(name, { skip: HAVE ? false : 'no MobaXterm files in this copy' }, fn); };
const def = (file: string): Definition => readDefinition(readFileSync(`reference/mobaxterm/${file}.msyn`, 'utf8'));
const paint = (d: Definition, line: string): string =>
  spansFor(d, line).map((s) => `${s.slot}:${line.slice(s.from, s.to)}`).join(' ');

// Every one of MobaXterm's own definitions has to load whole. A pattern this engine refuses is dropped
// quietly by the reader, so counting the rules is what catches a translation that went wrong: three of
// these were being dropped when this was first written, and the words he could see on his screen were
// exactly the ones missing.
test('every rule of every definition MobaXterm shipped is understood', () => {
  assert.equal(def('2-ok-error').rules.length, 6);
  assert.equal(def('3-shell').rules.length, 7);
  assert.equal(def('4-network').rules.length, 7);
  assert.equal(def('5-perl').rules.length, 7);
  assert.equal(def('6-keywords-shell').rules.length, 7);
  assert.equal(def('1-fill-in-sample').rules.length, 8);
});

// Deploy output of the kind he reads every day, with the colour each word came out in on his own MobaXterm
// (2026-11-21). This is the whole point of the exercise: the same words in the same colours.
test('deploy output comes out as his MobaXterm paints it', () => {
  const d = def('6-keywords-shell');
  assert.equal(paint(d, '    cleanup: disk 34% -> 30% | prev kept: prev-20261121_0511 | prev removed: 1 | refused (in use): none | src_bak removed: 1'),
    'yellow:refused magenta:none');
  assert.equal(paint(d, '    receiving app-server:latest from the build host (binary 8c2bff6badcf); no compile on this box'),
    'red:no');
  assert.equal(paint(d, 'relay  (ubuntu@10.99.0.9, /home/ubuntu/app, app-relay)'),
    'magenta:10.99.0.9');
  assert.equal(paint(d, '    building (several minutes on ARM; it looks frozen and is not)...'),
    'cyan:building');
});

test('his own shell source comes out as his MobaXterm paints it', () => {
  const d = def('6-keywords-shell');
  assert.equal(paint(d, 'for c in 30 31 32 33; do printf "x"; done; echo'),
    'magenta:for cyan:printf magenta:done cyan:echo');
  assert.equal(paint(d, '  if [ "$(hostname)" = vmi3452826 ] || { echo "STOP"; exit 1; }'),
    'magenta:if red:$(hostname) blue:|| cyan:echo magenta:exit');
});

// `refused` is in their Red and in their Yellow. On his screen it is yellow, so a later rule paints over
// an earlier one. Painted the other way round this test is the one that says so.
test('a later rule paints over an earlier one, as theirs do', () => {
  assert.equal(paint(def('6-keywords-shell'), 'the box refused it'), 'yellow:refused');
});

// A word at the very start of a line has no character before it, and nearly every rule of theirs begins by
// matching one. Without the padding, the first word of every line would never be coloured.
test('a word at the start of a line is coloured like any other', () => {
  assert.equal(paint(def('6-keywords-shell'), 'refused'), 'yellow:refused');
  assert.equal(paint(def('6-keywords-shell'), 'echo hello'), 'cyan:echo');
});

test('what is painted is the word, not the gap or the punctuation beside it', () => {
  const d = def('6-keywords-shell');
  for (const [line, want] of [
    ['x = none;', 'magenta:none'],
    ['[10.99.0.9]', 'magenta:10.99.0.9'],
    ['a && b', 'blue:&&'],
  ] as const) assert.equal(paint(d, line), want);
});

test('a definition of plain words, not a regular expression, is read as plain words', () => {
  const d = def('1-fill-in-sample');
  assert.equal(paint(d, 'here is RedKeyword1 and CyanKeyword2'), 'red:RedKeyword1 cyan:CyanKeyword2');
});

test('nothing in a line the rules say nothing about is painted', () => {
  assert.deepEqual(spansFor(def('6-keywords-shell'), 'total 48'), []);
  assert.deepEqual(spansFor(def('6-keywords-shell'), ''), []);
});

// Their exporter writes one character as U+FFFD and it is two different things in the same file.
test('a letter their exporter lost becomes any character, so the word still matches', () => {
  assert.equal(translate('gre�ka'), 'gre.ka');
  assert.equal(translate('informa��o'), 'informa..o');
  assert.equal(paint(def('6-keywords-shell'), 'eine Datei greška hier'), 'red:greška');
});

test('their line boundary becomes this engine’s', () => {
  assert.equal(translate('(�( *)?#[^�]+)+'), '(^( *)?#[^]+)+');
  assert.equal(translate('[ ;�]'), '(?:[ ;]|^|$)');
  assert.equal(translate('[^�]'), '[^]');
});

test('their way of writing “not a backslash” is understood', () => {
  assert.equal(translate('[^\\](\\$)'), '[^\\\\](\\$)');
});

test('a class that opens with a closing bracket holds that bracket', () => {
  assert.equal(translate('[]=>]'), '[\\]=>]');
});

// A line of pathological length cannot be allowed to hold the terminal up.
test('a monstrous line is given up on rather than chewed for ever', () => {
  const d = def('6-keywords-shell');
  const line = 'refused '.repeat(5000);
  const began = Date.now();
  const got = spansFor(d, line);
  assert.ok(Date.now() - began < 1000, `took ${Date.now() - began}ms`);
  assert.ok(got.length > 0 && got.length <= 401, `${got.length} spans`);
});
