// The chooser of land.ts on this PC, and one question asked with it (F6). Kept out of main.ts, which is
// already past the size anything should be extended at.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LandShown } from '../common/ipc';
import { drivesFrom, Land, type LandIO, type LandRoot } from './land';

type Known = 'desktop' | 'downloads' | 'documents' | 'pictures' | 'music' | 'videos';
const KNOWN: { at: Known; name: string; glyph: string }[] = [
  { at: 'desktop', name: 'Desktop', glyph: 'desktop' },
  { at: 'downloads', name: 'Downloads', glyph: 'download' },
  { at: 'documents', name: 'Documents', glyph: 'text' },
  { at: 'pictures', name: 'Pictures', glyph: 'image' },
  { at: 'music', name: 'Music', glyph: 'music' },
  { at: 'videos', name: 'Videos', glyph: 'video' },
];

const isFolder = async (at: string): Promise<boolean> => {
  try {
    return (await stat(at)).isDirectory();
  } catch {
    return false;
  }
};

// Which drives there are, with their labels, asked of Windows once a run and kept: the labels are what tell
// "Gaming (D:)" from "Data (E:)", and Node has no way to read one. Asked the moment the list opens, so the
// first chooser does not wait for it; a chooser opened before the answer has the letters alone.
let drivesAsked: Promise<LandRoot[]> | null = null;
function windowsDrives(): Promise<LandRoot[]> {
  drivesAsked ??= new Promise<LandRoot[]>((resolve) => {
    const script = 'Get-CimInstance Win32_LogicalDisk | ForEach-Object { "$($_.DeviceID)|$($_.VolumeName)|$($_.DriveType)" }';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true }, (err, out) => {
      void (async () => {
        // Which roots hold Google Drive's own "My Drive", asked without blocking (B8.1).
        const roots = err ? [] : [...String(out).matchAll(/^([A-Z]):\|/gm)].map((m) => `${m[1]}:\\`);
        const myDrive = new Set<string>();
        for (const r of roots) if (await isFolder(path.join(r, 'My Drive'))) myDrive.add(r);
        const found = err ? [] : drivesFrom(String(out), (root) => myDrive.has(root));
        if (found.length > 0) return resolve(found);
        // No answer from Windows: the letters that are there, unnamed rather than missing.
        drivesAsked = null;
        const letters: LandRoot[] = [];
        for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
          try {
            await access(`${l}:\\`);
            letters.push({ path: `${l}:\\`, name: `${l}:`, kind: 'drive', glyph: 'drive' });
          } catch {
            // not a drive
          }
        }
        resolve(letters);
      })();
    });
  });
  return drivesAsked;
}
export const warmDrives = (): void => void (process.platform === 'win32' ? windowsDrives() : undefined);

export function pcLand(getPath: (name: Known) => string): LandIO {
  return {
    async roots() {
      const quick: LandRoot[] = [];
      for (const k of KNOWN) {
        let at = '';
        try {
          at = getPath(k.at);
        } catch {
          continue;
        }
        if (at !== '' && (await isFolder(at))) quick.push({ path: at, name: k.name, kind: 'known', glyph: k.glyph });
      }
      const drives = process.platform === 'win32' ? await windowsDrives() : [{ path: '/', name: 'This computer', kind: 'drive' as const, glyph: 'drive' }];
      return { quick, drives };
    },
    async folders(at) {
      const all = await readdir(at, { withFileTypes: true });
      // Links are not followed: on Windows the old "My Music" kind inside Documents are links that refuse
      // every listing, and a link elsewhere leads out of the folder it seems to be in.
      return all.filter((d) => d.isDirectory() && !d.isSymbolicLink()).map((d) => d.name);
    },
    isFolder,
    async makeFolder(at) {
      await mkdir(at);
    },
    sep: path.sep,
    caseless: process.platform === 'win32',
  };
}

// Proved by writing, as Settings has proved a folder since 2026-11-18: Windows answers "writable" for a folder
// it will then refuse.
export async function canWrite(folder: string): Promise<boolean> {
  const proof = path.join(folder, `.berth-can-write-${randomBytes(6).toString('hex')}`);
  try {
    await writeFile(proof, '');
    await rm(proof, { force: true });
    return true;
  } catch {
    return false;
  }
}

export type LandCmd =
  | { do: 'pick' | 'toggle' | 'open' | 'shut'; at: number }
  | { do: 'type'; text: string }
  | { do: 'always'; on: boolean }
  | { do: 'naming'; on: boolean }
  | { do: 'name'; text: string }
  | { do: 'go' | 'cancel' };

// A message from the window, taken only if every field is what the chooser expects.
export function landCmdOf(c: unknown): LandCmd | null {
  const m = c as Record<string, unknown> | null;
  const at = m?.['at'];
  const text = m?.['text'];
  const on = m?.['on'];
  const row = typeof at === 'number' && Number.isInteger(at) && at >= 0 && at < 100_000;
  const words = typeof text === 'string' && text.length <= 4096;
  switch (m?.['do']) {
    case 'pick':
    case 'toggle':
    case 'open':
    case 'shut':
      return row ? { do: m['do'], at: at as number } : null;
    case 'type':
    case 'name':
      return words ? { do: m['do'], text: text as string } : null;
    case 'always':
    case 'naming':
      return typeof on === 'boolean' ? { do: m['do'], on } : null;
    case 'go':
    case 'cancel':
      return { do: m['do'] };
    default:
      return null;
  }
}

// One question: where does this land. It ends with a folder Berth can write into, or with nothing.
export class LandAsk {
  private always = false;
  private naming = false;
  private fault = '';
  private seq = 0;
  private finish!: (answer: { folder: string; always: boolean } | undefined) => void;
  readonly answer = new Promise<{ folder: string; always: boolean } | undefined>((r) => (this.finish = r));
  private busy: Promise<void> = Promise.resolve();

  constructor(
    private readonly land: Land,
    private readonly purpose: 'download' | 'settings',
    private readonly title: string,
    private readonly changed: () => void,
  ) {}

  shown(): LandShown {
    return { purpose: this.purpose, title: this.title, path: this.land.where(), rows: this.land.rows(), always: this.always, naming: this.naming, fault: this.fault, seq: this.seq };
  }

  // One at a time, in the order he pressed: a listing that is slow never lets a later press land first.
  take(c: LandCmd): void {
    this.busy = this.busy.then(() => this.step(c)).then(() => {
      this.seq++;
      this.changed();
    });
  }

  private async step(c: LandCmd): Promise<void> {
    this.fault = '';
    if (c.do === 'pick') this.land.pick(c.at);
    else if (c.do === 'toggle') await this.land.toggle(c.at);
    else if (c.do === 'open') await this.land.toggle(c.at, true);
    else if (c.do === 'shut') await this.land.toggle(c.at, false);
    else if (c.do === 'type') {
      const text = c.text.trim();
      if (text === '' || text.length > 4096 || !path.isAbsolute(text) || !(await this.land.goTo(text))) this.fault = 'No such folder';
    } else if (c.do === 'always') this.always = c.on && this.purpose === 'download';
    else if (c.do === 'naming') this.naming = c.on;
    else if (c.do === 'name') {
      this.fault = await this.land.newFolder(c.text);
      if (this.fault === '') this.naming = false;
    } else if (c.do === 'cancel') this.finish(undefined);
    else if (c.do === 'go') {
      const folder = this.land.where();
      if (folder === '') this.fault = 'Choose a folder first';
      else if (!(await canWrite(folder))) this.fault = 'Not writable: choose another';
      else this.finish({ folder, always: this.always });
    }
  }
}

export async function openLand(io: LandIO, start: string, purpose: 'download' | 'settings', title: string, changed: () => void): Promise<LandAsk> {
  return new LandAsk(await Land.open(io, start), purpose, title, changed);
}
