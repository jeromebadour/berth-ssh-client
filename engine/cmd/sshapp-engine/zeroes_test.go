package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// Every field on the answer whose zero is a real answer, held one by one.
//
// `omitempty` leaves a false bool and a zero number out of the message altogether, so a field carrying it
// can only ever travel as one of its two values: the window hears "yes" and never once hears "no". That is
// not a style question, it is a flag that latches. It cost a day: after one folder on a disk that could
// hold no trash, every delete anywhere on the box was refused, because `noTrash` could say true and could
// never say false again (FINDING-a-false-that-could-not-travel.md). An emptying that took nothing said
// nothing at all, for the same reason.
//
// Both of those are pointers now, and this test is why they stay pointers. The rest of the sweep of
// 2026-11-27 found no third one: every other `omitempty` on the answer is either a field whose absence and
// whose zero mean the same thing to the window, or one with a companion flag that travels in its place.
// Each is named below with the reason it is allowed, so that adding `omitempty` to something new is a
// decision rather than a habit.
func TestAZeroThatIsARealAnswerCanTravel(t *testing.T) {
	// A trash that holds nothing, on a disk that CAN hold one, emptied and freeing nothing. Every number
	// and every flag here is at its zero, and every one of them is the truth about what happened.
	page := filePage{ID: 7, Done: true, NoTrash: boolOf(false), Emptied: intOf(0)}
	raw, err := json.Marshal(page)
	if err != nil {
		t.Fatalf("the page would not go into a message at all: %v", err)
	}
	msg := string(raw)
	for _, want := range []string{`"noTrash":false`, `"emptied":0`} {
		if !strings.Contains(msg, want) {
			t.Errorf("a zero that is a real answer did not travel: wanted %s in %s", want, msg)
		}
	}
	// And it comes back as what it was, rather than as a field the far end has to guess at.
	var back filePage
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("the message would not come back: %v", err)
	}
	if back.NoTrash == nil || *back.NoTrash != false {
		t.Errorf("noTrash came back as %v, so the window cannot be told a disk CAN hold a trash", back.NoTrash)
	}
	if back.Emptied == nil || *back.Emptied != 0 {
		t.Errorf("emptied came back as %v, so an emptying that took nothing says nothing", back.Emptied)
	}
}

// The other side of it: a page about something else does not carry either of them, because a listing has
// no opinion about whether a disk can hold a trash and must not be read as having one.
func TestAPageThatIsNotAboutThemCarriesNeither(t *testing.T) {
	raw, err := json.Marshal(filePage{ID: 8, Rows: []fileRow{{Name: "a", Kind: "file"}}, Done: true})
	if err != nil {
		t.Fatalf("the page would not go into a message at all: %v", err)
	}
	msg := string(raw)
	for _, never := range []string{`"noTrash"`, `"emptied"`} {
		if strings.Contains(msg, never) {
			t.Errorf("a listing carried %s, which it has no opinion about: %s", never, msg)
		}
	}
}

// Who owns a file, when the owner is root. Root's number is 0, which `omitempty` leaves out, so the number
// alone could never say "root": it travels with a companion flag that is true exactly when the number is
// real. This is the shape the two above should have had, and it is kept honest here.
func TestRootsOwnNumberIsStillAnAnswer(t *testing.T) {
	raw, err := json.Marshal(fileRow{Name: "a", Kind: "file", UID: 0, HasID: true})
	if err != nil {
		t.Fatalf("the row would not go into a message at all: %v", err)
	}
	var back fileRow
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("the row would not come back: %v", err)
	}
	if !back.HasID {
		t.Fatalf("the flag that says the number is real did not travel: %s", raw)
	}
	if back.UID != 0 {
		t.Errorf("uid came back as %d, not root's own 0", back.UID)
	}
}

func boolOf(b bool) *bool { return &b }
func intOf(n int) *int    { return &n }
