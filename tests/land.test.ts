import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { drivesFrom, Land, type LandIO } from '../src/main/land';
import { landCmdOf, LandAsk } from '../src/main/land-pc';

// A real folder tree on disk, with the chooser's roots pointed into it.
async function pc(): Promise<{ io: LandIO; root: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'berth-land-'));
  for (const d of ['Drive/Shared/Archive', 'Drive/Shared/Inbox', 'Drive/Keys', 'Drive/$Recycle.Bin', 'Home/Downloads/inside', 'Home/Desktop']) await mkdir(path.join(root, d), { recursive: true });
  await writeFile(path.join(root, 'Drive/a-file.txt'), 'x');
  await symlink(path.join(root, 'Drive/Keys'), path.join(root, 'Drive/link-to-keys'));
  const io: LandIO = {
    async roots() {
      return {
        quick: [
          { path: path.join(root, 'Home/Desktop'), name: 'Desktop', kind: 'known', glyph: 'desktop' },
          { path: path.join(root, 'Home/Downloads'), name: 'Downloads', kind: 'known', glyph: 'download' },
        ],
        drives: [{ path: path.join(root, 'Drive'), name: 'Data (E:)', kind: 'drive', glyph: 'drive' }],
      };
    },
    async folders(at) {
      return (await readdir(at, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.isSymbolicLink()).map((d) => d.name);
    },
    async isFolder(at) {
      return stat(at).then((s) => s.isDirectory(), () => false);
    },
    async makeFolder(at) {
      await mkdir(at);
    },
    sep: path.sep,
    caseless: false,
  };
  return { io, root };
}

test('the chooser opens standing in the last folder, with every folder above it open', async () => {
  const { io, root } = await pc();
  const land = await Land.open(io, path.join(root, 'Drive/Shared/Archive'));
  const rows = land.rows();
  assert.deepEqual(rows.map((r) => r.name), ['Desktop', 'Downloads', 'Data (E:)', 'Keys', 'Shared', 'Archive', 'Inbox']);
  assert.equal(rows.find((r) => r.here)?.name, 'Archive');
  assert.equal(land.where(), path.join(root, 'Drive/Shared/Archive'));
  // Only folders, and not Windows' machinery, and not links.
  assert.ok(!rows.some((r) => r.name === 'a-file.txt' || r.name === '$Recycle.Bin' || r.name === 'link-to-keys'));
  // The lines: Archive sits under Shared, which is not the last in its folder, so a line runs past it.
  const consoleRow = rows.find((r) => r.name === 'Archive')!;
  assert.deepEqual(consoleRow.runs, [false, false]);
  assert.equal(consoleRow.last, false);
  assert.equal(rows.find((r) => r.name === 'Inbox')!.last, true);
  assert.equal(rows.find((r) => r.name === 'Downloads')!.group, 0);
  assert.equal(rows.find((r) => r.name === 'Keys')!.group, 1);
});

test('a folder gone since opens at the nearest folder above it that is still there', async () => {
  const { io, root } = await pc();
  const land = await Land.open(io, path.join(root, 'Drive/Shared/Gone/Deeper'));
  assert.equal(land.where(), path.join(root, 'Drive/Shared'));
});

test('a folder inside a known folder opens under that known folder, not down the drive', async () => {
  const { io, root } = await pc();
  const land = await Land.open(io, path.join(root, 'Home/Downloads/inside'));
  const rows = land.rows();
  assert.deepEqual(rows.map((r) => r.name).slice(0, 3), ['Desktop', 'Downloads', 'inside']);
});

test('a press stands in a row; the chevron opens and shuts; shutting a folder he stands inside stands in it', async () => {
  const { io, root } = await pc();
  const land = await Land.open(io, path.join(root, 'Drive/Shared/Archive'));
  land.rows();
  assert.ok(land.pick(3));
  assert.equal(land.where(), path.join(root, 'Drive/Keys'));
  land.pick(5);
  await land.toggle(4); // Shared shut while standing in Archive
  assert.equal(land.where(), path.join(root, 'Drive/Shared'));
  assert.ok(!land.rows().some((r) => r.name === 'Archive'));
  // A folder with nothing inside loses its chevron once looked into, and stays shut.
  const rows = land.rows();
  await land.toggle(rows.findIndex((r) => r.name === 'Keys'));
  const keys = land.rows().find((r) => r.name === 'Keys')!;
  assert.equal(keys.more, false);
  assert.equal(keys.open, false);
  assert.equal(land.pick(999), false);
});

test('New folder: made inside where it stands, and stood in; bad names refused, nothing made', async () => {
  const { io, root } = await pc();
  const land = await Land.open(io, path.join(root, 'Drive/Shared'));
  assert.equal(await land.newFolder('Fresh'), '');
  assert.equal(land.where(), path.join(root, 'Drive/Shared/Fresh'));
  assert.ok((await stat(path.join(root, 'Drive/Shared/Fresh'))).isDirectory());
  await land.goTo(path.join(root, 'Drive/Shared'));
  for (const bad of ['', '..', 'a/b', 'a\\b', 'con', 'name.', 'x'.repeat(121)]) assert.notEqual(await land.newFolder(bad), '', bad);
  assert.equal(await land.newFolder('Fresh'), 'Already there');
  assert.deepEqual((await readdir(path.join(root, 'Drive/Shared'))).sort(), ['Archive', 'Fresh', 'Inbox']);
});

test('a typed path moves it only to a folder that is there; it never makes one', async () => {
  const { io, root } = await pc();
  const ask = new LandAsk(await Land.open(io, path.join(root, 'Drive')), 'download', 't', () => undefined);
  ask.take({ do: 'type', text: path.join(root, 'Drive/Nope') });
  ask.take({ do: 'type', text: 'relative/path' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ask.shown().fault, 'No such folder');
  assert.equal(ask.shown().path, path.join(root, 'Drive'));
  await assert.rejects(stat(path.join(root, 'Drive/Nope')));
  ask.take({ do: 'type', text: path.join(root, 'Drive/Shared/Inbox') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ask.shown().path, path.join(root, 'Drive/Shared/Inbox'));
  assert.equal(ask.shown().fault, '');
  ask.take({ do: 'always', on: true });
  ask.take({ do: 'go' });
  assert.deepEqual(await ask.answer, { folder: path.join(root, 'Drive/Shared/Inbox'), always: true });
});

test('the tick is never on for the Settings chooser, and Cancel answers nothing', async () => {
  const { io, root } = await pc();
  const ask = new LandAsk(await Land.open(io, path.join(root, 'Drive')), 'settings', 't', () => undefined);
  ask.take({ do: 'always', on: true });
  ask.take({ do: 'cancel' });
  assert.equal(await ask.answer, undefined);
  assert.equal(ask.shown().always, false);
});

test('a message from the window is taken only if every field is the chooser\'s', () => {
  assert.deepEqual(landCmdOf({ op: 'land', do: 'pick', at: 3 }), { do: 'pick', at: 3 });
  for (const bad of [null, {}, { do: 'pick' }, { do: 'pick', at: -1 }, { do: 'pick', at: 1.5 }, { do: 'pick', at: '3' }, { do: 'type', text: 7 }, { do: 'type', text: 'x'.repeat(4097) }, { do: 'always', on: 'yes' }, { do: 'rm', at: 1 }]) assert.equal(landCmdOf(bad), null, JSON.stringify(bad));
  // Nothing else a message carries is kept: no path rides along with a press.
  assert.deepEqual(landCmdOf({ do: 'go', path: 'C:\\Windows' }), { do: 'go' });
});

test('drives are named as Explorer names them, and Google Drive is told apart', () => {
  const out = drivesFrom('C:||3\r\nD:|Gaming|3\r\nG:|Google Drive|3\r\nH:||3\r\nZ:|share|4\r\nnot a line\r\n', (root) => root === 'H:\\');
  assert.deepEqual(out.map((d) => [d.name, d.kind, d.path]), [
    ['Local Disk (C:)', 'drive', 'C:\\'],
    ['Gaming (D:)', 'drive', 'D:\\'],
    ['Google Drive (G:)', 'cloud', 'G:\\'],
    ['Google Drive (H:)', 'cloud', 'H:\\'],
    ['share (Z:)', 'drive', 'Z:\\'],
  ]);
});
