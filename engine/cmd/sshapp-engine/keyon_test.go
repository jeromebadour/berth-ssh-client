package main

import (
	"encoding/json"
	"strings"
	"testing"

	"sshapp/engine/internal/frame"
	"sshapp/engine/internal/lab/hostile"
)

func keyOnNotice(fs []frame.Frame) map[string]any {
	for _, f := range fs {
		if f.Type != frame.TypeNotice {
			continue
		}
		var v map[string]any
		if json.Unmarshal(f.Body, &v) == nil && v["notice"] == "key-on" {
			return v
		}
	}
	return nil
}

// A tab signed in with the box's password, as MobaXterm signs in (G1, 2026-12-21): the terminal comes up, and
// then Berth's key is put on and proved by a sign-in with the key alone.
func TestATabSignedInWithAPasswordPutsTheKeyOnAndProvesIt(t *testing.T) {
	r := newRig(t, rigOpt{noKey: true, password: "the-box-password", putKeyOn: true, box: func(c *hostile.Config) { c.FilesUnder = t.TempDir() }})
	r.wait("the link to be up", isUp)
	fs := r.wait("the key to be put on", func(fs []frame.Frame) bool { return keyOnNotice(fs) != nil })
	v := keyOnNotice(fs)
	if v["ok"] != true || v["system"] != "linux" || v["where"] != "user" {
		t.Fatalf("the key was not said to be on and proved: %v", v)
	}
	// What was proved is real: the box now lets the key in, which is all a second sign-in could have shown.
	// The terminal he signed in to is untouched by all of it.
	if lastState(r.all())["state"] != "up" {
		t.Fatalf("the terminal did not stay up: %v", lastState(r.all()))
	}
}

// A wrong password is said as a sign-in that failed, and nothing is put on anywhere.
func TestAWrongPasswordIsAFailedSignInAndPutsNothingOn(t *testing.T) {
	r := newRig(t, rigOpt{noKey: true, password: "not-the-password", boxTakes: "the-box-password", putKeyOn: true})
	fs := r.wait("the link to end", func(fs []frame.Frame) bool { return lastState(fs)["state"] == "ended" })
	if st := lastState(fs); st["cause"] != "sign-in-failed" {
		t.Fatalf("a wrong password was not said as a failed sign-in: %v", st)
	}
	if keyOnNotice(r.all()) != nil {
		t.Fatal("something was said about a key on a sign-in that never happened")
	}
}

// A box that says the key went on and does not let it in: the key is said not to work, and the terminal he
// signed in to with the password is still his.
func TestAKeyThatDoesNotOpenTheBoxIsSaidAndTheTerminalStays(t *testing.T) {
	r := newRig(t, rigOpt{noKey: true, password: "the-box-password", putKeyOn: true, ignoreKeyOn: true})
	r.wait("the link to be up", isUp)
	v := keyOnNotice(r.wait("the key's answer", func(fs []frame.Frame) bool { return keyOnNotice(fs) != nil }))
	if v["ok"] != false || !strings.Contains(v["detail"].(string), "signing in with it did not work") {
		t.Fatalf("a key that does not open the box was not said as that: %v", v)
	}
	if lastState(r.all())["state"] != "up" {
		t.Fatalf("the terminal went with the key: %v", lastState(r.all()))
	}
}

// A box with a second factor (G1, as the first visit answered it since 2026-11-18): it asks for the password as
// a question of its own, which is answered from what he typed, then for a code, which goes to main and comes
// back. Signed in, the terminal is up.
func TestAPasswordSignInAnswersTheBoxsOwnQuestionsThroughMain(t *testing.T) {
	r := newRig(t, rigOpt{noKey: true, password: "the-box-password", asksOnly: true, box: func(c *hostile.Config) {
		c.Asks = [][]string{{"Password: "}, {"Verification code: "}}
		c.Shown = [][]bool{{false}, {true}}
		c.Answers = [][]string{{"the-box-password"}, {"123456"}}
	}})
	fs := r.wait("the box's question to reach main", func(fs []frame.Frame) bool {
		for _, f := range fs {
			if f.Type == frame.TypeAskQuestions {
				return true
			}
		}
		return false
	})
	var asked map[string]any
	for _, f := range fs {
		if f.Type == frame.TypeAskQuestions {
			_ = json.Unmarshal(f.Body, &asked)
		}
	}
	qs, _ := asked["questions"].([]any)
	if len(qs) != 1 || qs[0] != "Verification code: " {
		t.Fatalf("main was asked something other than the box's own code question: %v", asked)
	}
	body, _ := json.Marshal(map[string]any{"answers": []string{"123456"}})
	r.p.send(t, frame.TypeAnswers, body)
	r.wait("the link to be up", isUp)
}
