// Berth's own folder chooser (F6, his, 2026-12-22): where a download lands, and the folder Settings keeps.
// Windows' own picker was the one place Berth looked like "some default" next to MobaXterm's tree, which
// joins each folder to its parent with lines and tells a drive from a folder at a glance.
//
// The folders live here, in main. The window is told names, kinds and where each row sits in the tree, and
// answers with a row's place in the list it was told, never a path of its own (plan B2.7). The one exception
// is the path field, which is text he typed: it only moves the chooser, to a folder that already exists, and
// nothing lands anywhere until he presses Download here on a folder main itself is standing in.

import path from 'node:path';
import type { LandKind, LandRow } from '../common/ipc';

export interface LandRoot {
  path: string;
  name: string;
  kind: LandKind;
  glyph: string;
}

// What the chooser needs of this PC, so the tests can hand it a PC of their own.
export interface LandIO {
  roots(): Promise<{ quick: LandRoot[]; drives: LandRoot[] }>;
  folders(at: string): Promise<string[]>; // the names of the folders directly inside, or a throw
  isFolder(at: string): Promise<boolean>;
  makeFolder(at: string): Promise<void>; // makes exactly this one folder; throws if it is there or cannot be
  sep: typeof path.sep;
  caseless: boolean; // Windows: C:\Users and c:\users are one folder
}

interface Node {
  path: string;
  name: string;
  kind: LandKind;
  glyph: string;
  kids: Node[] | null; // null until it has been listed
  open: boolean;
  more: boolean; // a chevron: true until a listing finds nothing inside
  fault: string; // why its listing failed, said on its row
}

// Shown in the tree but never landed in: Windows' own machinery, which a person cannot use as a folder and
// which refuses a listing more often than not.
const NOT_A_PLACE = /^(\$|System Volume Information$|Config\.Msi$|Recovery$)/i;
// A folder name he types: one name, nothing that walks out of its parent, nothing Windows refuses.
const NAME_BAD = /[<>:"/\\|?*\u0000-\u001f]|^\.\.?$|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
export const NAME_MOST = 120;

export class Land {
  private quick: Node[] = [];
  private drives: Node[] = [];
  private here: Node | null = null;
  private order: Node[] = []; // the rows as last drawn, so a press names a row by its place in this list
  private constructor(private readonly io: LandIO) {}

  // Opens standing at `start`: the last folder used, or the nearest folder above it that still exists, so a
  // folder deleted since is never a dead end.
  static async open(io: LandIO, start: string): Promise<Land> {
    const land = new Land(io);
    const { quick, drives } = await io.roots();
    const node = (r: LandRoot): Node => ({ ...r, kids: null, open: false, more: true, fault: '' });
    land.quick = quick.map(node);
    land.drives = drives.map(node);
    let at = start;
    while (at !== '' && !(await io.isFolder(at))) {
      const up = path.dirname(at);
      if (up === at) at = '';
      else at = up;
    }
    if (at !== '') await land.goTo(at);
    if (!land.here) land.here = land.quick[0] ?? land.drives[0] ?? null;
    return land;
  }

  private same(a: string, b: string): boolean {
    return this.io.caseless ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
  private inside(root: string, p: string): boolean {
    const r = root.endsWith(this.io.sep) ? root : root + this.io.sep;
    return this.same(p, root) || (this.io.caseless ? p.toLowerCase().startsWith(r.toLowerCase()) : p.startsWith(r));
  }

  private async list(n: Node): Promise<void> {
    try {
      const names = (await this.io.folders(n.path)).filter((x) => !NOT_A_PLACE.test(x));
      names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
      // A folder listed again keeps what was open inside it.
      const was = new Map((n.kids ?? []).map((k) => [this.io.caseless ? k.name.toLowerCase() : k.name, k]));
      n.kids = names.map((name) => was.get(this.io.caseless ? name.toLowerCase() : name) ?? { path: path.join(n.path, name), name, kind: 'folder', glyph: 'folder', kids: null, open: false, more: true, fault: '' });
      n.more = n.kids.length > 0;
      n.fault = '';
    } catch (e) {
      n.kids = [];
      n.more = false;
      n.fault = (e as NodeJS.ErrnoException)?.code === 'EPERM' || (e as NodeJS.ErrnoException)?.code === 'EACCES' ? 'No access' : 'Not readable';
    }
  }

  // Stands in a folder, opening every folder above it. The deepest place that holds it is the one it opens
  // under, so a folder inside Downloads opens under Downloads and not four levels down a drive.
  async goTo(p: string): Promise<boolean> {
    const target = path.resolve(p);
    if (!(await this.io.isFolder(target))) return false;
    const holders = [...this.quick, ...this.drives].filter((r) => this.inside(r.path, target));
    holders.sort((a, b) => b.path.length - a.path.length);
    let n = holders[0];
    if (!n) return false;
    while (!this.same(n.path, target)) {
      if (n.kids === null) await this.list(n);
      n.open = true;
      const rest: string[] = target.slice(n.path.length).split(this.io.sep).filter((x) => x !== '');
      const first = rest[0] ?? '';
      const next: Node | undefined = n.kids!.find((k: Node) => this.same(k.name, first));
      if (!next) {
        // There, but not listed (Windows' machinery, or a name the listing left out): it is still where he
        // typed, so it is added to its parent's rows rather than refused.
        const made: Node = { path: path.join(n.path, rest[0]!), name: rest[0]!, kind: 'folder', glyph: 'folder', kids: null, open: false, more: true, fault: '' };
        n.kids!.push(made);
        n.more = true;
        n = made;
      } else n = next;
    }
    this.here = n;
    return true;
  }

  // The rows, in drawing order, with what the window needs to draw the lines that join them.
  rows(): LandRow[] {
    this.order = [];
    const out: LandRow[] = [];
    const walk = (list: Node[], runs: boolean[], group: 0 | 1): void => {
      list.forEach((n, i) => {
        const last = i === list.length - 1;
        this.order.push(n);
        out.push({ name: n.name, kind: n.kind, glyph: n.glyph, runs, last, open: n.open, more: n.more, here: n === this.here, group, fault: n.fault });
        if (n.open && n.kids) walk(n.kids, [...runs, !last], group);
      });
    };
    walk(this.quick, [], 0);
    walk(this.drives, [], 1);
    return out;
  }

  where(): string {
    return this.here?.path ?? '';
  }
  hereAt(): number {
    return this.order.findIndex((n) => n === this.here);
  }

  // A press on a row stands in it. The window answers with the row's place in the list it was last told.
  pick(at: number): boolean {
    const n = this.order[at];
    if (!n) return false;
    this.here = n;
    return true;
  }

  // The chevron, a double press, or the arrow keys: a folder's insides shown or put away.
  async toggle(at: number, open?: boolean): Promise<boolean> {
    const n = this.order[at];
    if (!n) return false;
    const want = open ?? !n.open;
    if (want && n.kids === null) await this.list(n);
    n.open = want && n.more;
    // Putting away the folder he is standing inside would leave him standing nowhere he can see.
    if (!n.open && this.here && this.here !== n && this.inside(n.path, this.here.path)) this.here = n;
    return true;
  }

  // A new folder inside the one he is standing in, which he then stands in.
  async newFolder(name: string): Promise<string> {
    const n = this.here;
    const clean = name.trim();
    if (!n) return 'Choose a folder first';
    if (clean === '') return 'Name it first';
    if (clean.length > NAME_MOST || NAME_BAD.test(clean)) return 'Not a folder name';
    const at = path.join(n.path, clean);
    try {
      await this.io.makeFolder(at);
    } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'Already there' : 'Not made: no access';
    }
    await this.list(n);
    n.open = true;
    const made = n.kids!.find((k) => this.same(k.name, clean));
    if (made) this.here = made;
    return '';
  }
}

// Which drive is which, from what Windows says about each one: its letter, its label and its type. A drive
// with no label is called what Explorer calls it. Google Drive is a drive like any other to Windows; it is
// told apart by its label, or by the "My Drive" folder its own app keeps at its root.
export function drivesFrom(lines: string, hasMyDrive: (root: string) => boolean): LandRoot[] {
  const out: LandRoot[] = [];
  for (const line of lines.split(/\r?\n/)) {
    const m = /^([A-Z]):\|([^|]*)\|(\d+)$/.exec(line.trim());
    if (!m) continue;
    const [, letter, label, type] = m;
    const root = `${letter}:\\`;
    const named = label!.trim();
    const cloud = /google drive/i.test(named) || hasMyDrive(root);
    const kindName = type === '2' ? 'Removable Disk' : type === '4' ? 'Network Drive' : type === '5' ? 'CD Drive' : 'Local Disk';
    out.push({ path: root, name: `${named !== '' ? named : cloud ? 'Google Drive' : kindName} (${letter}:)`, kind: cloud ? 'cloud' : 'drive', glyph: cloud ? 'cloud' : 'drive' });
  }
  return out;
}
