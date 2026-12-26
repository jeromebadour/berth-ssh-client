import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMobaFile, pathIn, privateOf } from '../src/common/moba.js';

// The lines below carry the shape of his own file and none of its addresses: a repo that may one day be
// looked at holds no real box of his (the standing rule on what may sit in a public tree).
const FILE = [
  '[Bookmarks]',
  'SubRep=',
  'ImgNum=42',
  'One Box=#109#0%10.0.0.1%22%root%%0%-1%%%%%0%-1%0%_CurrentDrive_:\\Keys\\one.pub%%-1%0%0%0%%1080%%0%0%1%',
  'Odd Port=#109#0%10.0.0.2%22100%ubuntu%%-1%-1%%%%%0%-1%0%D:\\Keys\\two%%-1%0%0%0%',
  'No Key=#109#0%10.0.0.3%%admin%%-1%-1%%%%%0%-1%0%%%-1%0%',
  'A Desktop=#98#0%10.0.0.4%3389%someone%%-1%',
  '',
  '[Bookmarks_2]',
  'SubRep=Servers\\\\EU',
  'ImgNum=41',
  'In A Folder=#109#0%10.0.0.5%2222%deploy%%-1%-1%%%%%0%-1%0%%%-1%',
  '',
  '[Colors]',
  'Should Not Appear=#109#0%10.0.0.9%22%root%%0%',
].join('\r\n');

test('every SSH session comes across, in the order the file holds them', () => {
  const got = readMobaFile(FILE, 'F:');
  assert.deepEqual(got.map((s) => s.name), ['One Box', 'Odd Port', 'No Key', 'In A Folder']);
});

test('a session outside a bookmark folder is not read at all', () => {
  assert.equal(readMobaFile(FILE, 'F:').some((s) => s.host === '10.0.0.9'), false);
});

test('a session that is not SSH is passed over rather than half-read', () => {
  assert.equal(readMobaFile(FILE, 'F:').some((s) => s.host === '10.0.0.4'), false);
});

test('the address, the port and the user are read from their own places', () => {
  const [one] = readMobaFile(FILE, 'F:');
  assert.deepEqual({ host: one!.host, port: one!.port, user: one!.user }, { host: '10.0.0.1', port: '22', user: 'root' });
});

test('a port they wrote out is kept, whatever it is', () => {
  assert.equal(readMobaFile(FILE, 'F:')[1]!.port, '22100');
});

test('a port they left blank is 22, which is what MobaXterm means by it', () => {
  assert.equal(readMobaFile(FILE, 'F:')[2]!.port, '22');
});

test('their drive word becomes the drive their file was read from', () => {
  assert.equal(readMobaFile(FILE, 'F:')[0]!.key, 'F:\\Keys\\one.pub');
});

test('a path that is already a drive is left exactly as it is', () => {
  assert.equal(readMobaFile(FILE, 'F:')[1]!.key, 'D:\\Keys\\two');
});

test('their drive word is left alone when the drive is not known, rather than guessed', () => {
  assert.equal(readMobaFile(FILE, '')[0]!.key, '_CurrentDrive_:\\Keys\\one.pub');
  assert.equal(pathIn('_CurrentDrive_:\\x', 'not a drive'), '_CurrentDrive_:\\x');
});

test('a session they held no key for says so, with an empty field and not a made-up path', () => {
  assert.equal(readMobaFile(FILE, 'F:')[2]!.key, '');
});

test('the folder a session sat in comes with it, written for a person and not as a path', () => {
  const got = readMobaFile(FILE, 'F:');
  assert.equal(got[0]!.folder, '');
  assert.equal(got[3]!.folder, 'Servers / EU');
});

test('the public half they keep is turned into the private half that signs in', () => {
  assert.equal(privateOf('F:\\Keys\\one.pub'), 'F:\\Keys\\one');
  assert.equal(privateOf('F:\\Keys\\two'), 'F:\\Keys\\two');
  assert.equal(privateOf(''), '');
});

test('a line with no equals sign, and a comment, are not sessions', () => {
  assert.deepEqual(readMobaFile(['[Bookmarks]', '; a note', 'plain text', '=nothing'].join('\n'), 'F:'), []);
});
