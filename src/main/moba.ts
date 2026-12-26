// Bringing his MobaXterm sessions in. Main's half: the file is read here, the key files beside it are read
// here, and the bytes stay here. A view is told names and addresses and never a path (plan B2.7).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { privateOf, readMobaFile, type MobaSession } from '../common/moba';
import { readHostKeys, type MobaHostKey } from './moba-hostkeys';

export interface HeldRow {
  s: MobaSession;
  keyFile: string; // the private key's path, as worked out from theirs; empty where they named none
  bytes: Buffer | null; // that file's bytes, once read; null where there was none to read
  opened: boolean; // the key opened and is ready to go with the box
  locked: boolean; // the key is a key, and it wants a passphrase
  // The passphrase that really opened this key, empty for a key that wanted none. Kept per key, because a
  // passphrase given for a key that does not want one is refused by the key process, not ignored.
  pass: Buffer;
  // The identity he already trusts for this box, out of their own store and checked against the fingerprint
  // they kept with it. Null when they had none for this address, or when it did not check out.
  known: MobaHostKey | null;
}

export interface MobaHeld {
  name: string; // the file's own name
  rows: HeldRow[];
  fault: string;
}

// At most this many sessions out of one file. A file is his own, but it is still a file being read: a list
// longer than this is a file that is not what it claims to be, and the window would not hold it anyway.
export const MOST_SESSIONS = 200;

export async function readSessions(file: string): Promise<MobaHeld> {
  const name = path.basename(file);
  let text: string;
  try {
    const raw = await readFile(file);
    // Their file is written in the system's own eight-bit code page or in UTF-8, and names can carry
    // letters outside ASCII either way. UTF-8 is tried first and the bytes are kept as Latin-1 when it is
    // not UTF-8, which is what their own exporter writes.
    text = raw.toString('utf8');
    if (text.includes('�')) text = raw.toString('latin1');
  } catch (err) {
    return { name, rows: [], fault: `That file could not be read: ${String(err)}`.slice(0, 120) };
  }
  const drive = /^([A-Za-z]:)/.exec(path.resolve(file))?.[1] ?? '';
  const found = readMobaFile(text, drive);
  // Their host keys live in the same file, so they are read in the same pass.
  const known = readHostKeys(text);
  if (found.length === 0) return { name, rows: [], fault: 'No SSH sessions were found in that file' };
  const rows: HeldRow[] = [];
  for (const s of found.slice(0, MOST_SESSIONS)) {
    const keyFile = s.key === '' ? '' : privateOf(s.key);
    let bytes: Buffer | null = null;
    if (keyFile !== '') {
      try {
        bytes = await readFile(keyFile);
      } catch {
        bytes = null; // the key moved, or sits on a drive that is not here: the box can still come across
      }
    }
    rows.push({ s, keyFile, bytes, opened: false, locked: false, pass: Buffer.alloc(0), known: known.find((k) => k.host === s.host && k.port === Number(s.port)) ?? null });
  }
  return { name, rows, fault: '' };
}

export function forgetSessions(held: MobaHeld | null): void {
  if (!held) return;
  for (const r of held.rows) {
    r.bytes?.fill(0);
    r.bytes = null;
    r.pass.fill(0);
    r.pass = Buffer.alloc(0);
  }
  held.rows = [];
}
