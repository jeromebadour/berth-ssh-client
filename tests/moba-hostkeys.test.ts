import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHostKeys } from '../src/main/moba-hostkeys.js';

// The two keys below were made by a library that is not this code (python cryptography), and both the key's
// numbers and the fingerprint come from it, so this is checked against something that did not write it. No
// box of his is in here: their addresses are invented.
const ED_Y = '0x7f1e58f700a1c69d11f536f0a25a1e2f40088b5e700aac47cc9de6acd79be37e';
const ED_FP = 'c2:71:32:10:ed:86:e9:60:aa:18:b9:b3:c2:2f:de:ae:85:a2:ac:22:b8:a9:0e:15:02:03:ec:f1:d1:7e:69:48';
const RSA_N = '0xafe67df9ce758c17bb2c2cf3c14487f539bd8bc5caacebcd3c7befda6434b504c1fe58b73e1ab2cd5d0b106def4520bb6607daea9e3b42a4401a1e09ac507029872cfcf22969cffc694937c43dd0c7bf86d63515d415f475cb68bbd7c79394f193261d7300e238df6f8511859f0228fad07f63b8f689598dc01a19804db87b3521cf20fa5d2104a53573ab92ca99a040d63afbd0c98a4b1e4597549ef42353f8a3e11a3cb8fa6a485aad9b53fc63e1ad63590f65ecd7799e0ddeadb8dc9a6d6e1a2ed599b1391b63fce960bb329fd324b6c1f54e7b6d811e752a70238c046e579860ef26fd47eb041d8a2706393a4d32d3ebf0c2cb86e7673dd7cf181e7794ed';
const RSA_FP = '79:89:7b:9d:69:6f:4d:33:16:eb:84:69:d2:87:d2:c3:5a:27:91:1d:04:ba:d9:b6:c7:ca:9f:9f:65:a1:67:5f';

const file = (...lines: string[]): string => ['[Misc]', 'Something=1', '[SSH_Hostkeys]', ...lines, '[Colors]', 'Black=0,0,0'].join('\r\n');

test('a key they kept is rebuilt, and its fingerprint is the one they wrote down', () => {
  const got = readHostKeys(file(`ssh-ed25519@22:10.0.0.1=0x0,${ED_Y}`, `sha256-ssh-ed25519@22:10.0.0.1=${ED_FP}`));
  assert.equal(got.length, 1);
  assert.equal(got[0]!.host, '10.0.0.1');
  assert.equal(got[0]!.port, 22);
  assert.equal(got[0]!.kind, 'ssh-ed25519');
  assert.equal(got[0]!.fingerprint, 'SHA256:wnEyEO2G6WCqGLmzwi/eroWirCK4qQ4VAgPs8dF+aUg');
  assert.ok(got[0]!.line.startsWith('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5'), got[0]!.line);
});

test('their word for an RSA key is rsa2, and it comes out as SSH names it', () => {
  const got = readHostKeys(file(`rsa2@22100:10.0.0.2=0x10001,${RSA_N}`, `sha256-rsa2@22100:10.0.0.2=${RSA_FP}`));
  assert.equal(got.length, 1);
  assert.equal(got[0]!.kind, 'ssh-rsa');
  assert.equal(got[0]!.port, 22100);
  assert.equal(got[0]!.fingerprint, 'SHA256:eYl7nWlvTTMW64Rp0ofSw1onkR0Eutm2x8qfn2WhZ18');
  assert.ok(got[0]!.line.startsWith('ssh-rsa AAAAB3NzaC1yc2E'), got[0]!.line);
});

test('a key whose fingerprint does not agree with it is not taken at all', () => {
  const wrong = ED_FP.replace(/^c2/, 'c3');
  assert.deepEqual(readHostKeys(file(`ssh-ed25519@22:10.0.0.1=0x0,${ED_Y}`, `sha256-ssh-ed25519@22:10.0.0.1=${wrong}`)), []);
});

test('a key with no fingerprint of theirs beside it is not taken: there is nothing to check it against', () => {
  assert.deepEqual(readHostKeys(file(`ssh-ed25519@22:10.0.0.1=0x0,${ED_Y}`)), []);
});

test('a host with two keys on file keeps the one that matches, which is the one in use', () => {
  // What a rebuilt box leaves behind: the old key under the plain name and the new one under _1, with one
  // fingerprint for the host. Only one of them can hash to it.
  const old = '0x1111111111111111111111111111111111111111111111111111111111111111';
  const got = readHostKeys(file(
    `ssh-ed25519@22:10.0.0.3=0x0,${old}`,
    `ssh-ed25519@22:10.0.0.3_1=0x0,${ED_Y}`,
    `sha256-ssh-ed25519@22:10.0.0.3=${ED_FP}`,
  ));
  assert.equal(got.length, 1);
  assert.equal(got[0]!.fingerprint, 'SHA256:wnEyEO2G6WCqGLmzwi/eroWirCK4qQ4VAgPs8dF+aUg');
});

test('the port is part of which key belongs to which box', () => {
  const got = readHostKeys(file(`ssh-ed25519@2222:10.0.0.4=0x0,${ED_Y}`, `sha256-ssh-ed25519@2222:10.0.0.4=${ED_FP}`));
  assert.equal(got[0]!.port, 2222);
});

test('nothing outside their host-key section is read, and a kind Berth cannot rebuild is passed over', () => {
  const stray = ['[Bookmarks]', `ssh-ed25519@22:10.0.0.9=0x0,${ED_Y}`, `sha256-ssh-ed25519@22:10.0.0.9=${ED_FP}`].join('\r\n');
  assert.deepEqual(readHostKeys(stray), []);
  assert.deepEqual(readHostKeys(file('ecdsa-sha2-nistp256@22:10.0.0.5=0x1,0x2', 'sha256-ecdsa-sha2-nistp256@22:10.0.0.5=' + ED_FP)), []);
});

test('an x that is odd gives a different key from an x that is even, which is what that bit is for', () => {
  const odd = readHostKeys(file(`ssh-ed25519@22:10.0.0.6=0x1,${ED_Y}`, `sha256-ssh-ed25519@22:10.0.0.6=${ED_FP}`));
  assert.deepEqual(odd, []); // the same y with the other parity is another key, so it fails its own check
});
