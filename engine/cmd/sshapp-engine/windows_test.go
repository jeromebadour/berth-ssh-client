package main

import (
	"encoding/json"
	"testing"

	"sshapp/engine/internal/frame"
	"sshapp/engine/internal/lab/hostile"
)

// G2: a place that keeps running is tmux, and a Windows box has none. The tab says that, as its own cause,
// rather than "the box would not open a shell", and asks the box for nothing on the way.
func TestAPlaceThatKeepsRunningOnAWindowsBoxEndsSayingWhy(t *testing.T) {
	r := newRig(t, rigOpt{folder: "/C:/srv", tmux: "build", box: func(c *hostile.Config) { c.Windows = true }})
	fs := r.wait("the tab to end", func(fs []frame.Frame) bool {
		for _, f := range fs {
			if f.Type == frame.TypeState {
				var v map[string]any
				if json.Unmarshal(f.Body, &v) == nil && v["state"] == "ended" {
					return true
				}
			}
		}
		return false
	})
	for _, f := range fs {
		if f.Type != frame.TypeState {
			continue
		}
		var v map[string]any
		if json.Unmarshal(f.Body, &v) == nil && v["state"] == "ended" {
			if v["cause"] != "no-tmux" {
				t.Fatalf("it ended as %v", v)
			}
			return
		}
	}
}
