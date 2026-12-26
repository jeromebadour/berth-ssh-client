package link

// Putting Berth's own key on a box, in the sign-in he has just made with its password (G1, 2026-12-21; plan
// B2.5, entry 5, which until then ran only on the first visit). He ticks "Use a key from now on" and this is
// what it does: works out which system the box is, adds the key where that system's SSH server reads keys
// for this account, and says where. Whether the key then really opens the box is proved by signing in with
// it alone, which is not this file's to do: a line written into a file is not a key that works.
//
// The key is the only thing a caller gives, and it is not a string taken on trust: it is parsed, and what goes
// into a command is the key's own type and bytes and the one word "berth", rebuilt here. Nothing in a box's
// name or anything a person typed can reach a command.

import (
	"context"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// How long putting the key on may take. It is a few file operations on the box.
const KeyOnDeadline = 30 * time.Second

// What the command prints when it has done its work, and where the key went. A box that prints anything else
// has not been shown to have done it.
var keyOnSaid = regexp.MustCompile(`(?m)^berth-key-on (user|administrators)\r?$`)

// System is what a box is, as far as putting a key on it goes.
type System string

const (
	Linux   System = "linux"   // anything with a POSIX shell and ~/.ssh: Linux, the BSDs, macOS
	Windows System = "windows" // Windows' own OpenSSH server
)

// KeyOn is what putting the key on came to.
type KeyOn struct {
	System System
	Where  string // "user": the account's own authorized_keys; "administrators": Windows' file for that group
}

var ErrKeyNotOn = errors.New("link: the box did not say the key was put on")

// PutKeyOn adds the public key to the box for the account this link signed in as.
func (l *Link) PutKeyOn(ctx context.Context, publicKey string) (KeyOn, error) {
	pub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(publicKey))
	if err != nil {
		return KeyOn{}, errors.New("link: that is not a public key")
	}
	line := pub.Type() + " " + base64.StdEncoding.EncodeToString(pub.Marshal()) + " berth"
	sys := l.System()
	cmd := keyOnLinux(line)
	if sys == Windows {
		cmd = keyOnWindows(line)
	}
	out, err := l.run(ctx, cmd, "Berth's key", KeyOnDeadline, 4<<10)
	if err != nil {
		return KeyOn{System: sys}, err
	}
	m := keyOnSaid.FindStringSubmatch(out)
	if m == nil {
		return KeyOn{System: sys}, ErrKeyNotOn
	}
	return KeyOn{System: sys, Where: m[1]}, nil
}

// systemOf reads what the box is from the line it named itself with before anything else was said (G2,
// 2026-12-22). Windows' own OpenSSH always says OpenSSH_for_Windows there. This was asked of the box's file
// subsystem before, which cost a round trip on every tab that opens in a folder and, on a box whose files
// were slow to answer, held the terminal back until they did.
func systemOf(version string) System {
	if strings.Contains(version, "OpenSSH_for_Windows") {
		return Windows
	}
	return Linux
}

// keyOnLinux: the account's own ~/.ssh/authorized_keys, made if it is not there, readable by nobody else when
// it is new, the key added once and only if it is not there already, on a line of its own even when the file
// did not end in one.
func keyOnLinux(line string) string {
	q := "'" + line + "'"
	return `umask 077; mkdir -p ~/.ssh && f=~/.ssh/authorized_keys && touch "$f" && ` +
		`if ! grep -qxF ` + q + ` "$f"; then if [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ]; then echo >> "$f"; fi; printf '%s\n' ` + q + ` >> "$f"; fi && ` +
		`echo berth-key-on user`
}

// keyOnWindows: Windows' OpenSSH reads a member of the Administrators group's keys from one file for the
// whole group, %ProgramData%\ssh\administrators_authorized_keys, and refuses that file unless only
// Administrators and SYSTEM can touch it; everyone else's from %USERPROFILE%\.ssh\authorized_keys. Membership
// is read by the group's own SID, which is the same in every language. Written as ASCII, because a file
// PowerShell 5.1 writes by default starts with a byte-order mark, and sshd reads that as part of the first key.
// Sent encoded, so it runs the same under cmd or PowerShell, whichever the box starts for a command.
func keyOnWindows(line string) string {
	script := `$ErrorActionPreference='Stop'
$k='` + line + `'
$admin=[bool]((whoami /groups) -match 'S-1-5-32-544')
if($admin){$f=Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'}else{$d=Join-Path $env:USERPROFILE '.ssh';New-Item -ItemType Directory -Force -Path $d|Out-Null;$f=Join-Path $d 'authorized_keys'}
$has=$false;$pre=''
if(Test-Path $f){$t=[IO.File]::ReadAllText($f);$has=($t -split "\r?\n") -contains $k;if($t.Length -gt 0 -and -not $t.EndsWith("` + "`n" + `")){$pre="` + "`r`n" + `"}}
if(-not $has){[IO.File]::AppendAllText($f,$pre+$k+"` + "`r`n" + `",[Text.Encoding]::ASCII)}
if($admin){icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'|Out-Null}
'berth-key-on '+$(if($admin){'administrators'}else{'user'})`
	return powerShell(script, true)
}
