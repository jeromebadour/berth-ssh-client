# Berth

A desktop SSH client for Windows: a terminal and a file pane side by side for each server, with
everything that touches a key or a password kept out of the window.

![Berth: a server's files on the left, its terminal on the right](docs/berth.png)

## What it does

- **One tab per server**, with the files and the terminal of the same session side by side. Tabs on the
  same server stay together, and the tabs you had open come back when you start it again.
- **Files you can work with**: browse, upload and download by dragging, rename, delete to a trash on the
  server (kept for seven days), and each transfer checked against the server's own hash where the server
  can give one.
- **A terminal that reads like a log**: each command and its output are marked as a block you can copy or
  save on its own, and a command that is still running shows on its tab.
- **Your MobaXterm sessions brought across** from MobaXterm's own export file.

### A new server, the way any client does it

Berth shows the fingerprint of whatever answered and asks you to trust it; you can compare it with what the
server itself prints first. From then on a changed identity stops the connection before anything is sent.
Then the password, once. With **Use a key from now on** ticked, Berth puts a key of its own on the server in
that same sign-in, proves it works by signing in with the key alone, and never asks again.

<p>
  <img src="docs/trust.png" width="49%" alt="Trust a new server: the fingerprint of what answered">
  <img src="docs/sign-in.png" width="49%" alt="Sign in to a new server, with Use a key from now on">
</p>

### Every command is its own block

A right press on a command's mark copies the command, the command and its output, or saves the output to a
file, without dragging a selection across the screen.

![One command's own menu](docs/blocks.png)

## How it is built

![The window, main, one engine per tab and the key process](docs/how-it-is-built.svg)

- **The window** is web pages in Chromium's sandbox, with no access to Node. It holds no key and keeps no
  password.
- **Main** is Electron's own process. It decides, keeps every path, and checks every message the window
  sends before acting on it.
- **One engine per tab**, written in Go, speaks SSH and SFTP. It pins the server's identity and puts the
  post-quantum `mlkem768x25519-sha256` key exchange first where the server offers it; the status bar shows
  when a link is post-quantum.
- **The key process** is the only place keys exist. It gives back signatures and public halves, never a key.
  It also keeps your server list, sealed with a key made from your password by Argon2id and encrypted with
  XChaCha20-Poly1305, both from Go's own crypto libraries.
- **Berth never types into your session.** The only commands it runs on a server are its own small, fixed
  ones (the folder a tab starts in, tmux for a place that keeps running, a file's hash) and the key install
  you agree to. Everything done to files goes over SFTP.
- **No telemetry, no update checks, no network traffic** other than the SSH connections you open. Every
  web request from the window's pages that is not the app's own is refused, and the spellchecker that would
  fetch dictionaries is off. A link in the terminal opens only after you confirm it, in your own browser.

About 33,000 lines of TypeScript and 18,600 of Go, outside the vendored libraries.

## How it was tested

Every change is checked against the real app, not a mock of it:

- **Window probes** drive the built app on a virtual screen with real presses and keys, against an SSH
  server written to be awkward (slow listings, refused reads, dropped links, odd file names). Over 900
  checks across three runs, on Linux and on Windows.
- **Every protection is mutation-tested**: the code it guards is broken on purpose and the probe has to
  fail. A check that cannot fail is treated as a fault.
- **Unit tests** in TypeScript (25 files) and Go (41 files), fuzzing of the parsers in Go, `govulncheck`
  on the engine, and a Windows package that has to come out byte for byte the same whether it was built on
  Linux or Windows.

## Building it

There are no releases yet. To build from source you need Node (the version in `.node-version`) and Bash
(Git Bash on Windows); the Go toolchain is fetched and checked by hash.

```bash
npm ci --ignore-scripts
node node_modules/electron/install.js
bash scripts/get-go.sh
bash scripts/build.sh
```

`bash scripts/check.sh` runs the tests, and `node scripts/package.mjs` puts the packages in `out/`.

## Licence

MIT. See [LICENSE](LICENSE).
