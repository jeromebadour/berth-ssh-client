package link

// A box running Windows' own OpenSSH (G2, 2026-12-22). The two things this app runs on a box besides putting
// its key on, the start of a place in a folder and a file's hash, were POSIX shell lines: `cd ... && exec
// "$SHELL" -l` and `sha256sum`. Neither exists there, so on his first Windows box a place with a folder
// opened nothing and every check after a transfer said the box could not check it.
//
// On Windows both go to PowerShell, sent encoded, so they run the same whichever shell the box starts for a
// command (cmd or PowerShell, its own setting) and nothing in a path can be read as anything but a path.

import (
	"encoding/base64"
	"errors"
	"strings"
	"unicode/utf16"
)

// ErrNoTmuxHere is a place that keeps running asked of a Windows box, which has no tmux.
var ErrNoTmuxHere = errors.New("link: a place that keeps running needs tmux, and a Windows box has none")

// System says what the box is, from the name it gave itself when the link opened. Nothing is asked of it.
func (l *Link) System() System {
	return systemOf(string(l.conn.ServerVersion()))
}

// powerShell is a script as one command line PowerShell runs: UTF-16 little-endian, then base64, which is the
// form -EncodedCommand takes. once runs it and ends; otherwise it stays, as a terminal.
func powerShell(script string, once bool) string {
	units := utf16.Encode([]rune(script))
	b := make([]byte, len(units)*2)
	for i, u := range units {
		b[2*i] = byte(u)
		b[2*i+1] = byte(u >> 8)
	}
	if once {
		return "powershell -NoProfile -NonInteractive -EncodedCommand " + base64.StdEncoding.EncodeToString(b)
	}
	return "powershell -NoLogo -NoExit -EncodedCommand " + base64.StdEncoding.EncodeToString(b)
}

// winPath is a path as Windows' file subsystem gives it ("/C:/Users/him/x") written the way Windows reads one
// ("C:\Users\him\x"), in PowerShell's single quotes. A control character is refused, as it is for a POSIX
// box, because what comes back is read as lines.
func winPath(path string) (string, error) {
	if path == "" {
		return "", ErrNameNotSafe
	}
	for _, r := range path {
		if r < 0x20 || r == 0x7f {
			return "", ErrNameNotSafe
		}
	}
	p := path
	if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
		p = p[1:]
	}
	p = strings.ReplaceAll(p, "/", `\`)
	// Inside PowerShell's single quotes a quote is written twice, and nothing else is read: no $, no backtick.
	return "'" + strings.ReplaceAll(p, "'", "''") + "'", nil
}

// hashWindows asks PowerShell for the same hash, printed the way the POSIX tools print it, so one reader takes
// both answers.
func hashWindows(which Hash, path string) (string, error) {
	q, err := winPath(path)
	if err != nil {
		return "", err
	}
	algo := "SHA256"
	if which == MD5 {
		algo = "MD5"
	}
	return powerShell(`$ErrorActionPreference='Stop'
(Get-FileHash -Algorithm `+algo+` -LiteralPath `+q+`).Hash.ToLower()+'  -'`, true), nil
}

// startWindows is a place's folder on a Windows box: PowerShell, standing in that folder, staying open as the
// terminal. A folder that is not there is said by PowerShell in the terminal, and the shell stays.
func startWindows(folder, tmux string) (string, error) {
	if tmux != "" {
		return "", ErrNoTmuxHere
	}
	if folder == "" {
		return "", nil
	}
	if err := plainEnough(folder); err != nil {
		return "", err
	}
	q, err := winPath(folder)
	if err != nil {
		return "", ErrFolderName
	}
	return powerShell(`Set-Location -LiteralPath `+q, false), nil
}
