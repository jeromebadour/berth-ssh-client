package main

import (
	"os"
	"path/filepath"
	"testing"

	"sshapp/engine/internal/lab/hostile"
)

// His second tab on a far box, 2026-12-22 (faults WB49PG, KX4A7N): a new tab's pane asks for its folder at once, which on a
// slow box is before there is a link, and it was answered "no link" while the link was only being made. The
// ask is sent straight after the aim here, with nothing waited for, and it comes back with the folder.
func TestAFolderAskedForBeforeTheLinkIsUpIsListedOnceItIs(t *testing.T) {
	box := t.TempDir()
	if err := os.MkdirAll(filepath.Join(box, "var", "log"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(box, "var", "log", "early.txt"), []byte("here before the link\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r := newRig(t, rigOpt{folder: "/var/log", box: func(c *hostile.Config) { c.FilesUnder = box }})
	ask(t, r, map[string]any{"id": float64(1), "do": "list", "path": "/var/log"})
	ps := pages(r.wait("the early ask to be answered", ended(1)), 1)
	if e := last(ps, "error"); e != nil && e != "" {
		t.Fatalf("the early ask was answered %v", e)
	}
	found := false
	for _, p := range ps {
		rows, _ := p["rows"].([]any)
		for _, row := range rows {
			if m, _ := row.(map[string]any); m["name"] == "early.txt" {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("the folder came back without its file: %v", ps)
	}
}

// The other half: a link that never comes still answers what waited for it, as "no link", so the pane is
// never left waiting for ever.
func TestAnAskThatWaitedForALinkThatNeverCameIsAnsweredNoLink(t *testing.T) {
	r := newRig(t, rigOpt{pin: newKey(t).PublicKey(), box: func(c *hostile.Config) { c.FilesUnder = t.TempDir() }})
	ask(t, r, map[string]any{"id": float64(1), "do": "list", "path": "/"})
	ps := pages(r.wait("the waiting ask to be answered", ended(1)), 1)
	if e := last(ps, "error"); e != "no-link" {
		t.Fatalf("it was answered %v", e)
	}
}
