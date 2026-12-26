// The identities MobaXterm already pinned, read from their own file.
//
// Why this is safe to copy: a host key is public, and the trust in it is his, made the day he first connected
// to each box and used every day since. Berth is not taking another app's word for anything it cannot check,
// because their file holds two things for each host, and they have to agree:
//
//   ssh-ed25519@22:<host>=0x<x>,0x<y>              the key itself, in PuTTY's numbers
//   sha256-ssh-ed25519@22:<host>=aa:a2:cc:...      the fingerprint they recorded for it
//
// So the key is rebuilt here, hashed here, and kept only when the hash is the one they wrote down. A row that
// does not agree with itself is dropped and its box is checked the usual way. That also settles a host with
// two keys on file, which happens when a box is rebuilt: only one of them hashes to the fingerprint, and it
// is the one in use (seen on a real box, 2026-11-21).

import { createHash } from 'node:crypto';

export interface MobaHostKey {
  kind: string; // as SSH names it: ssh-ed25519, ssh-rsa
  host: string;
  port: number;
  line: string; // the key as an authorized-keys line, which is what a box's identity is kept as
  fingerprint: string; // SHA256:..., as OpenSSH prints it
}

const lenPrefixed = (b: Buffer): Buffer => Buffer.concat([Buffer.from([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]), b]);

// A number as SSH writes one: big-endian, and never with the top bit set, which would read as negative.
function mpint(hex: string): Buffer {
  let h = hex.replace(/^0x/i, '');
  if (h.length % 2 === 1) h = `0${h}`;
  let b = Buffer.from(h, 'hex');
  let at = 0;
  while (at < b.length - 1 && b[at] === 0) at += 1; // no leading zero bytes of their own
  b = b.subarray(at);
  if ((b[0] ?? 0) & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return lenPrefixed(b);
}

// ed25519's public key is one point, and PuTTY keeps it as its two coordinates. SSH keeps y in 32 bytes,
// smallest byte first, with the top bit carrying whether x is odd. No arithmetic is needed for that.
function ed25519Blob(xHex: string, yHex: string): Buffer | null {
  const x = BigInt(xHex);
  const y = BigInt(yHex);
  if (x < 0n || y < 0n || y >= 1n << 255n) return null;
  const enc = Buffer.alloc(32);
  let n = y;
  for (let i = 0; i < 32; i++) {
    enc[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  if (x & 1n) enc[31] = (enc[31] ?? 0) | 0x80;
  return Buffer.concat([lenPrefixed(Buffer.from('ssh-ed25519')), lenPrefixed(enc)]);
}

function rsaBlob(eHex: string, nHex: string): Buffer {
  return Buffer.concat([lenPrefixed(Buffer.from('ssh-rsa')), mpint(eHex), mpint(nHex)]);
}

export function fingerprintOfBlob(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

// Their fingerprint, written as hex pairs, as the one OpenSSH prints.
function fromHexPairs(said: string): string | null {
  const hex = said.trim().toLowerCase().replace(/:/g, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  return `SHA256:${Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '')}`;
}

const HEAD = /^(sha256-)?(ssh-ed25519|ssh-rsa|rsa2|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521)@(\d{1,5}):(.+)$/;

export function readHostKeys(text: string): MobaHostKey[] {
  // Their key names are not all SSH's names: PuTTY's own word for an RSA key is rsa2.
  const named = (k: string): string => (k === 'rsa2' ? 'ssh-rsa' : k);
  type Said = { kind: string; host: string; port: number; nums: string[] };
  const keys: Said[] = [];
  const saidFingerprint = new Map<string, string>(); // kind@port:host without the _n they add for a second key
  let inSection = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('[')) {
      inSection = /^\[SSH_Hostkeys\]$/i.test(line);
      continue;
    }
    if (!inSection) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const head = HEAD.exec(line.slice(0, at));
    if (!head) continue;
    const kind = named(head[2]!);
    const port = Number(head[3]);
    // A second key for the same host is written host_1, host_2 and so on. The name is theirs; the host is
    // what is before it.
    const host = head[4]!.replace(/_\d+$/, '');
    const value = line.slice(at + 1).trim();
    if (head[1] === 'sha256-') {
      const print = fromHexPairs(value);
      if (print) saidFingerprint.set(`${kind}@${port}:${host}`, print);
      continue;
    }
    const nums = value.split(',').map((n) => n.trim()).filter((n) => /^0x[0-9a-fA-F]+$/.test(n));
    if (nums.length === 2) keys.push({ kind, host, port, nums });
  }
  const out: MobaHostKey[] = [];
  for (const k of keys) {
    const want = saidFingerprint.get(`${k.kind}@${k.port}:${k.host}`);
    if (!want) continue; // nothing of theirs to check it against, so nothing is taken from it
    const blob = k.kind === 'ssh-ed25519' ? ed25519Blob(k.nums[0]!, k.nums[1]!) : k.kind === 'ssh-rsa' ? rsaBlob(k.nums[0]!, k.nums[1]!) : null;
    if (!blob) continue;
    const print = fingerprintOfBlob(blob);
    if (print !== want) continue; // the key and the fingerprint they kept do not agree: it is not taken
    if (out.some((o) => o.host === k.host && o.port === k.port)) continue;
    out.push({ kind: k.kind, host: k.host, port: k.port, line: `${k.kind} ${blob.toString('base64')}`, fingerprint: print });
  }
  return out;
}
