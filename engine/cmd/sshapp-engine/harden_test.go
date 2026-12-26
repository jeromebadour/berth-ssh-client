package main

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"sshapp/engine/internal/frame"
)

// Plan B9. What the key process asks the system for about its own memory is said in its hello, so main reads
// it instead of assuming it. The asking is best-effort on purpose: a system that refuses must never stop the
// key process, because without the key process he cannot sign in to any box he owns.
func TestTheKeyProcessSaysWhatItAskedTheSystemFor(t *testing.T) {
	dir := t.TempDir()
	p := start(t)
	aim, _ := json.Marshal(map[string]any{"v": 1, "role": "keys", "file": filepath.Join(dir, "list.berth"), "cost": map[string]any{"time": 1, "memoryKiB": 65536, "threads": 2}})
	p.send(t, frame.TypeAim, aim)
	h := p.read(t)
	if h.Type != frame.TypeHello {
		t.Fatalf("hello: %#x %s", h.Type, h.Body)
	}
	var said struct {
		Role     string   `json:"role"`
		Hardened []string `json:"hardened"`
	}
	if err := json.Unmarshal(h.Body, &said); err != nil {
		t.Fatalf("the hello cannot be read: %v (%s)", err, h.Body)
	}
	if said.Role != "keys" {
		t.Fatalf("role: %q", said.Role)
	}
	// Always a line, never an empty list: nothing asked for has to read as nothing asked for, because an
	// empty list and a list that was lost on the way look the same to whoever reads the log.
	if len(said.Hardened) == 0 {
		t.Fatal("the hello said nothing about what was asked for")
	}
	for _, line := range said.Hardened {
		if strings.TrimSpace(line) == "" {
			t.Fatalf("an empty line among what was asked for: %q", said.Hardened)
		}
	}
	if runtime.GOOS != "windows" && !bytes.Contains(h.Body, []byte("nothing asked for")) {
		t.Fatalf("off Windows there is nothing to ask for, and it has to say so: %q", said.Hardened)
	}

	// And the process is alive and answering after the asking, whatever the system said to it.
	k := &kp{t: t, p: p}
	if v := k.password(pwCreate, []byte(goodPassword)); v["ok"] != true {
		t.Fatalf("the key process did not work after the asking: %v", v)
	}
}
