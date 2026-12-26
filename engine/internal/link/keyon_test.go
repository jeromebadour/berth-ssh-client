package link

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"golang.org/x/crypto/ssh"
)

// G1 (2026-12-21) against a real OpenSSH server on this machine: a sign-in with the account's password, then
// Berth's key put on in that sign-in, then a sign-in with the key alone. The fake lab box cannot prove any of
// this: what it accepts and where it reads keys are its own. This is the real server's sshd, its real
// password check and its real authorized_keys.
//
// It makes an account and runs a server, so it runs only where it is asked to: BERTH_REAL_SSHD=1, as root,
// with /usr/sbin/sshd present.
func realSSHD(t *testing.T) (addr string, host ssh.PublicKey, account, password, home string) {
	t.Helper()
	if os.Getenv("BERTH_REAL_SSHD") == "" {
		t.Skip("BERTH_REAL_SSHD is not set: this runs a real OpenSSH server and makes an account")
	}
	if os.Geteuid() != 0 {
		t.Skip("needs root, to run sshd and make an account")
	}
	if _, err := os.Stat("/usr/sbin/sshd"); err != nil {
		t.Skip("no /usr/sbin/sshd")
	}
	account = "berthpw"
	pw := make([]byte, 12)
	_, _ = rand.Read(pw)
	password = base64.RawURLEncoding.EncodeToString(pw)
	if _, err := user.Lookup(account); err != nil {
		if out, err := exec.Command("useradd", "-m", "-s", "/bin/sh", account).CombinedOutput(); err != nil {
			t.Fatalf("useradd: %v %s", err, out)
		}
	}
	cp := exec.Command("chpasswd")
	cp.Stdin = strings.NewReader(account + ":" + password + "\n")
	if out, err := cp.CombinedOutput(); err != nil {
		t.Fatalf("chpasswd: %v %s", err, out)
	}
	u, _ := user.Lookup(account)
	home = u.HomeDir
	_ = os.RemoveAll(filepath.Join(home, ".ssh"))

	dir := t.TempDir()
	keyFile := filepath.Join(dir, "host")
	if out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", keyFile).CombinedOutput(); err != nil {
		t.Fatalf("ssh-keygen: %v %s", err, out)
	}
	pubBytes, _ := os.ReadFile(keyFile + ".pub")
	host, _, _, _, _ = ssh.ParseAuthorizedKey(pubBytes)
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr = ln.Addr().String()
	_ = ln.Close()
	port := strings.Split(addr, ":")[1]
	_ = os.MkdirAll("/run/sshd", 0o755)
	cfg := filepath.Join(dir, "sshd_config")
	_ = os.WriteFile(cfg, []byte(fmt.Sprintf(`Port %s
ListenAddress 127.0.0.1
HostKey %s
PasswordAuthentication yes
KbdInteractiveAuthentication no
PubkeyAuthentication yes
UsePAM no
PidFile %s/pid
StrictModes yes
Subsystem sftp internal-sftp
AllowUsers %s
`, port, keyFile, dir, account)), 0o600)
	srv := exec.Command("/usr/sbin/sshd", "-D", "-e", "-f", cfg)
	if err := srv.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srv.Process.Kill(); _ = srv.Wait() })
	for i := 0; i < 50; i++ {
		if c, err := net.DialTimeout("tcp", addr, 200*time.Millisecond); err == nil {
			_ = c.Close()
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	return addr, host, account, password, home
}

func newEd(t *testing.T) ssh.Signer {
	t.Helper()
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	s, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestAPasswordSignInPutsTheKeyOnAndTheKeyThenOpensTheBox(t *testing.T) {
	addr, host, account, password, home := realSSHD(t)
	key := newEd(t)
	target := Target{Addr: addr, User: account, HostKey: host}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	// The key alone does not open it yet: the box holds no key of Berth's.
	if _, err := Dial(ctx, target, key, Options{}); err == nil {
		t.Fatal("the key opened a box that holds no key of Berth's")
	}

	// A wrong password is said as a sign-in that failed, and nothing else.
	_, err := Dial(ctx, target, nil, Options{Password: password + "x"})
	var e *Error
	if !errors.As(err, &e) || e.Cause != SignInFailed {
		t.Fatalf("a wrong password was not said as a failed sign-in: %v", err)
	}

	// The password opens it, and in that sign-in the key goes on.
	l, err := Dial(ctx, target, nil, Options{Password: password})
	if err != nil {
		t.Fatalf("the password did not open the box: %v", err)
	}
	pub := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key.PublicKey())))
	on, err := l.PutKeyOn(ctx, pub)
	if err != nil || on.System != Linux || on.Where != "user" {
		t.Fatalf("the key was not put on: %+v %v", on, err)
	}
	// Twice is still once: a second run adds no second line.
	if _, err := l.PutKeyOn(ctx, pub); err != nil {
		t.Fatal(err)
	}
	l.Close()
	got, _ := os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
	if n := strings.Count(string(got), base64.StdEncoding.EncodeToString(key.PublicKey().Marshal())); n != 1 {
		t.Fatalf("the key is in the file %d times", n)
	}

	// And now the key alone opens it: that is what "the key is on" means.
	k, err := Dial(ctx, target, key, Options{})
	if err != nil {
		t.Fatalf("the key put on does not open the box: %v", err)
	}
	k.Close()

	// A file that did not end in a line ending: the key goes on a line of its own, not onto the end of
	// someone else's key.
	f := filepath.Join(home, ".ssh", "authorized_keys")
	other := newEd(t)
	otherLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(other.PublicKey())))
	_ = os.WriteFile(f, []byte(otherLine), 0o600)
	l2, err := Dial(ctx, target, nil, Options{Password: password})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l2.PutKeyOn(ctx, pub); err != nil {
		t.Fatal(err)
	}
	l2.Close()
	k2, err := Dial(ctx, target, key, Options{})
	if err != nil {
		t.Fatalf("after a file with no last line ending, the key does not open the box: %v", err)
	}
	k2.Close()
	k3, err := Dial(ctx, target, other, Options{})
	if err != nil {
		t.Fatalf("the key that was there before no longer opens the box: %v", err)
	}
	k3.Close()
}

// What goes to a Windows box. No Windows server runs here, so what is held is the shape: the script decodes,
// carries the key and nothing of a caller's but the key, writes ASCII, picks the group's file by SID, and
// locks it down the way Windows' sshd demands. It is proved on his own Windows box when it ships.
func TestWhatGoesToAWindowsBoxHasTheKeyAndTheRightFile(t *testing.T) {
	key := newEd(t)
	line := key.PublicKey().Type() + " " + base64.StdEncoding.EncodeToString(key.PublicKey().Marshal()) + " berth"
	cmd := keyOnWindows(line)
	const head = "powershell -NoProfile -NonInteractive -EncodedCommand "
	if !strings.HasPrefix(cmd, head) {
		t.Fatalf("not an encoded PowerShell command: %q", cmd[:40])
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(cmd, head))
	if err != nil || len(raw)%2 != 0 {
		t.Fatal("the command does not decode")
	}
	units := make([]uint16, len(raw)/2)
	for i := range units {
		units[i] = uint16(raw[2*i]) | uint16(raw[2*i+1])<<8
	}
	script := string(utf16.Decode(units))
	for _, want := range []string{"$k='" + line + "'", "S-1-5-32-544", "administrators_authorized_keys", "[Text.Encoding]::ASCII", "/inheritance:r", "*S-1-5-18:F", "berth-key-on"} {
		if !strings.Contains(script, want) {
			t.Fatalf("the script lacks %q", want)
		}
	}
	for _, v := range []string{"SSH-2.0-OpenSSH_for_Windows_9.5", "SSH-2.0-OpenSSH_for_Windows_8.1"} {
		if systemOf(v) != Windows {
			t.Fatalf("%s was not read as Windows", v)
		}
	}
	for _, v := range []string{"SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5", "SSH-2.0-OpenSSH_8.0", "SSH-2.0-Go", "SSH-2.0-dropbear_2022.83", ""} {
		if systemOf(v) != Linux {
			t.Fatalf("%s was read as Windows", v)
		}
	}
}
