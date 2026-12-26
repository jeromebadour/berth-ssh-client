// Before an engine is started, its file is hashed and compared with the hash that was written into the app's
// own code when it was built. A swapped or damaged engine is never started.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// Returns '' when the engine is the one this app was built with, or the reason it is not.
//
// This is a check of the file, then a start of the file: anything that could write into the app's own folder
// between the two could put another program there. That is not the layer that stops it. The layers that do
// are the machine-wide install (a program running as the person cannot write to Program Files) and the app
// archive's own integrity check; this one catches a damaged or stale engine, and says so.
export async function engineFault(engineFile: string, hashesFile: string, platformKey: string): Promise<string> {
  let expected: unknown;
  try {
    expected = (JSON.parse(await readFile(hashesFile, 'utf8')) as Record<string, unknown>)[platformKey];
  } catch {
    return 'the app has no record of its engine';
  }
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) return 'the app has no record of its engine for this system';
  let actual: string;
  try {
    actual = await hashFile(engineFile);
  } catch {
    return 'the engine file is missing';
  }
  // Named, both of them. The file it hashed and the file it took the expected hash from are two different
  // files in two different folders when the app is packaged, so "not the one this app was built with" could
  // mean either one is stale and the sentence did not say which (2026-11-22: a patch had updated the record
  // and the copy of the engine that a packaged app never reads, leaving the engine it does read behind, and
  // the message sent us looking at the wrong folder for twenty minutes). The first eight characters of each
  // hash are enough to tell them apart by eye and are not worth hiding: they are the hash of a program
  // anyone can hash for themselves.
  if (actual === expected) return '';
  return `the engine file is not the one this app was built with: ${engineFile} hashes to ${actual.slice(0, 8)}, and ${hashesFile} expects ${expected.slice(0, 8)}`;
}
