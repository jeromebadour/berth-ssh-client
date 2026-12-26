package main

import (
	"fmt"
	"io"
	"path/filepath"
	"testing"
	"time"

	"sshapp/engine/internal/frame"
)

// The key process serves one request at a time on purpose (plan B6): the list in memory is only ever touched
// by one goroutine, so no sign-in can read a half-changed list and no two saves can race for the file. The
// price of that order is that whatever is behind a save waits for the disk. These two hold both halves: that
// the order is really kept, and that the wait it costs stays far under the budget for a reaction.

// Order kept: a request that arrives while another is being served is not taken up until that one is done.
func TestTheKeyQueueServesOneRequestAtATime(t *testing.T) {
	const held = 300 * time.Millisecond

	r, w := io.Pipe()
	k := &keyProc{}
	o := &out{w: io.Discard}

	tookUp := make([]time.Duration, 0, 2)
	start := time.Now()
	done := make(chan int, 1)
	go func() {
		done <- serveKeys(r, k, o, func(f frame.Frame) {
			tookUp = append(tookUp, time.Since(start))
			if len(tookUp) == 1 {
				time.Sleep(held) // a save, writing three files
			}
		})
	}()

	for i := 0; i < 2; i++ {
		b, err := frame.Append(nil, frame.TypeKeyRequest, []byte(`{"id":1,"op":"keys"}`))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(b); err != nil {
			t.Fatal(err)
		}
	}
	// Both are on the wire before the first is answered: nothing here made the second arrive late.
	if sent := time.Since(start); sent > held/3 {
		t.Fatalf("the two requests took %v to send, too long to tell waiting from arriving late", sent)
	}

	time.Sleep(held + held/2)
	_ = w.Close()
	if code := <-done; code != exitOK {
		t.Fatalf("the queue ended with %d", code)
	}

	if len(tookUp) != 2 {
		t.Fatalf("the worker took up %d requests, wanted 2", len(tookUp))
	}
	if waited := tookUp[1] - tookUp[0]; waited < held-held/10 {
		t.Fatalf("the second request was taken up %v after the first: the queue served the two at once", waited)
	}
}

// The price of that order: a save, with the backup copy written, on a list far longer than anyone keeps,
// answers well inside the budget a reaction has. This is what says the queue costs nothing worth undoing.
func TestASaveAnswersInsideTheReactionBudget(t *testing.T) {
	const budget = 50 * time.Millisecond // mainDelayMs: the longest a reaction may take

	dir := t.TempDir()
	k := startKeys(t, filepath.Join(dir, "list.berth"))
	k.password(pwCreate, []byte(goodPassword))
	if v := k.ask("setBackupDir", map[string]any{"dir": t.TempDir()}); v["ok"] != true {
		t.Fatalf("setBackupDir: %v", v)
	}
	const many = 200
	for i := 1; i <= many; i++ {
		if v := k.ask("newKey", map[string]any{"name": fmt.Sprintf("k%d", i), "box": "b", "user": "u"}); v["ok"] != true {
			t.Fatalf("newKey %d: %v", i, v)
		}
	}
	at := time.Now()
	v := k.ask("deleteKey", map[string]any{"key": fmt.Sprintf("k%d", many)})
	took := time.Since(at)
	if v["ok"] != true {
		t.Fatalf("deleteKey: %v", v)
	}
	if v["backup"] != "written" {
		t.Fatalf("the backup copy was not written, so this did not time a whole save: %v", v)
	}
	if took > budget {
		t.Fatalf("a save on %d keys took %v, over the %v a reaction has", many, took, budget)
	}
	t.Logf("a save on %d keys, backup copy and all, answered in %v of %v", many, took, budget)
}
