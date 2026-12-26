package link

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sshapp/engine/internal/lab/hostile"
)

// G2, 2026-12-22: on a box running Windows' own OpenSSH, a place's folder and a file's hash both go through
// PowerShell, and on every other box they are exactly what they were. Each is checked against a box that
// names itself one way or the other, through Dial, OpenShell and Hash as the app calls them.

func TestWhatABoxIsComesFromTheNameItGivesItself(t *testing.T) {
	win := up(t, setup(t, func(c *hostile.Config) { c.Windows = true }))
	lin := up(t, setup(t, nil))
	if win.System() != Windows || lin.System() != Linux {
		t.Fatalf("read as %s and %s", win.System(), lin.System())
	}
}

func TestAWindowsPathIsWrittenTheWayWindowsReadsIt(t *testing.T) {
	for in, want := range map[string]string{
		"/C:/Users/him/x.log":       `'C:\Users\him\x.log'`,
		"/D:/srv/it's here":         `'D:\srv\it''s here'`,
		"/C:/srv/$(reboot)`id`;a&b": "'C:\\srv\\$(reboot)`id`;a&b'",
		"/C:/srv/naïve/日本":          `'C:\srv\naïve\日本'`,
	} {
		got, err := winPath(in)
		if err != nil || got != want {
			t.Errorf("%q: %s %v; wanted %s", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "/C:/a\nb", "/C:/a\rb", "/C:/\x1b[2J", "/C:/a\x00b"} {
		if _, err := winPath(bad); !errors.Is(err, ErrNameNotSafe) {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestAPlaceOnAWindowsBoxOpensPowerShellInItsFolder(t *testing.T) {
	w := setup(t, func(c *hostile.Config) { c.Windows = true; c.Sessions = true })
	l := up(t, w)
	sh, err := l.OpenShell(ShellOptions{Folder: "/C:/srv/it's here", Term: "xterm-256color", Cols: 120, Rows: 40})
	if err != nil {
		t.Fatal(err)
	}
	defer sh.Close()
	got := w.box.Sessions()
	if len(got) != 1 || !strings.HasPrefix(got[0].Command, "powershell -NoLogo -NoExit -EncodedCommand ") {
		t.Fatalf("the box was asked: %+v", got)
	}
	if script := hostile.DecodePowerShell(strings.TrimPrefix(got[0].Command, "powershell -NoLogo -NoExit -EncodedCommand ")); script != `Set-Location -LiteralPath 'C:\srv\it''s here'` {
		t.Fatalf("the script was %q", script)
	}
	// No folder: the box's own shell, whichever it is, as on any box.
	sh2, err := l.OpenShell(ShellOptions{Term: "xterm-256color", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	defer sh2.Close()
	if got := w.box.Sessions(); len(got) != 2 || got[1].Command != "" {
		t.Fatalf("a place with no folder asked for %+v", got)
	}
}

func TestAPlaceThatKeepsRunningIsRefusedOnAWindowsBoxBeforeAnythingIsAsked(t *testing.T) {
	w := setup(t, func(c *hostile.Config) { c.Windows = true; c.Sessions = true })
	l := up(t, w)
	if _, err := l.OpenShell(ShellOptions{Folder: "/C:/srv", Tmux: "build", Term: "xterm-256color", Cols: 80, Rows: 24}); !errors.Is(err, ErrNoTmuxHere) {
		t.Fatalf("got %v", err)
	}
	if got := w.box.Sessions(); len(got) != 0 {
		t.Fatalf("the box was asked for %d sessions", len(got))
	}
}

func TestALinuxBoxIsAskedExactlyWhatItWasBefore(t *testing.T) {
	w := setup(t, withSessions)
	l := up(t, w)
	sh, err := l.OpenShell(ShellOptions{Folder: "/srv/app", Term: "xterm-256color", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	defer sh.Close()
	if got := w.box.Sessions(); len(got) != 1 || got[0].Command != `cd -- '/srv/app' && exec "$SHELL" -l` {
		t.Fatalf("the box was asked: %+v", got)
	}
}

// The hash a Windows box gives is the real file's, read back through the same reader as a Linux box's
// answer, for a name with a quote and spaces in it, both hashes.
func TestAWindowsBoxIsAskedForAHashThroughPowerShellAndItIsTheFilesOwn(t *testing.T) {
	files := t.TempDir()
	body := []byte("a file on a windows box\r\n")
	if err := os.MkdirAll(filepath.Join(files, "srv"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "srv", "it's a file.txt"), body, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, windows := range []bool{true, false} {
		w := setup(t, func(c *hostile.Config) { c.Windows = windows; c.Sessions = true; c.FilesUnder = files })
		l := up(t, w)
		got, err := l.Hash(context.Background(), SHA256, "/srv/it's a file.txt")
		want := sha256.Sum256(body)
		if err != nil || got != hex.EncodeToString(want[:]) {
			t.Fatalf("windows %v: SHA-256 %q %v", windows, got, err)
		}
		got, err = l.Hash(context.Background(), MD5, "/srv/it's a file.txt")
		wantMD5 := md5.Sum(body)
		if err != nil || got != hex.EncodeToString(wantMD5[:]) {
			t.Fatalf("windows %v: MD5 %q %v", windows, got, err)
		}
		asked := w.box.Sessions()
		for _, s := range asked {
			if windows != strings.HasPrefix(s.Command, "powershell ") {
				t.Fatalf("windows %v was asked %q", windows, s.Command)
			}
		}
	}
}
