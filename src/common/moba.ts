// Reading MobaXterm's own session list, so his boxes come across instead of being typed in one by one.
//
// This is a reader for somebody else's file and nothing more. It invents no field and guesses no default
// beyond the one MobaXterm itself leaves out (a blank port is 22): where their file and our idea of a box
// disagree, their file is right, because the file is the thing he already has (his rule of 2026-11-21).
//
// Their shape, seen in his own `MobaXterm.ini`:
//
//   [Bookmarks]            a folder of sessions; `[Bookmarks_2]`, `[Bookmarks_3]` and so on are the others
//   SubRep=Servers\\EU     the folder's own name, empty at the top level
//   ImgNum=42              which picture the folder wears; nothing to us
//   web-eu=#109#0%203.0.113.10%22%ubuntu%%-1%-1%%%%%0%-1%0%C:\keys\x.pub%%-1%0%...
//
// The name is everything before the first `=`. The value is `#<type>#<icon>` and then fields cut by `%`:
// 1 the address, 2 the port, 3 the user, 14 the key file. **109 is SSH**; every other type is another kind
// of session altogether (RDP, VNC, a serial line) and is passed over rather than half-read.
//
// `_CurrentDrive_:` at the head of a path is MobaXterm's own word for the drive its portable copy sits on.

export interface MobaSession {
  name: string;
  folder: string; // the bookmark folder it sat in, empty at the top level
  host: string;
  port: string;
  user: string;
  key: string; // the key file as their file names it, drive and all; empty where they held none
}

const SSH = '109';

// What MobaXterm wrote as a path, with their own drive word resolved. `drive` is the drive their file was
// read from, as `E:`; without one the word is left alone, because a wrong path is worse than an unread one.
export function pathIn(written: string, drive: string): string {
  if (!written.startsWith('_CurrentDrive_:')) return written;
  if (!/^[A-Za-z]:$/.test(drive)) return written;
  return drive + written.slice('_CurrentDrive_:'.length);
}

// Every SSH session in one of their files, in the order the file holds them.
export function readMobaFile(text: string, drive = ''): MobaSession[] {
  const out: MobaSession[] = [];
  let inBookmarks = false;
  let folder = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      inBookmarks = /^\[Bookmarks(_\d+)?\]$/.test(line);
      folder = '';
      continue;
    }
    if (!inBookmarks) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1);
    if (name === 'SubRep') {
      // Their nesting is written with a doubled backslash. It is a name to show him, never a path to open.
      folder = value.replace(/\\\\/g, ' / ').trim();
      continue;
    }
    if (name === 'ImgNum' || !value.startsWith('#')) continue;
    const parts = value.split('%');
    const head = /^#(\d+)#/.exec(parts[0] ?? '');
    if (!head || head[1] !== SSH) continue;
    const host = (parts[1] ?? '').trim();
    if (host === '') continue;
    const port = (parts[2] ?? '').trim();
    out.push({
      name,
      folder,
      host,
      port: port === '' ? '22' : port,
      user: (parts[3] ?? '').trim(),
      key: pathIn((parts[14] ?? '').trim(), drive),
    });
  }
  return out;
}

// MobaXterm keeps the **public** half's path, and a key is signed in with the private half, which sits
// beside it under the same name. A path that does not end in `.pub` is already the private one.
export function privateOf(key: string): string {
  return key.endsWith('.pub') ? key.slice(0, -'.pub'.length) : key;
}
