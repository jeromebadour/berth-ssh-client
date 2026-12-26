package main

import (
	"bytes"
	"encoding/base64"
	"testing"
	"time"

	"sshapp/engine/internal/lab/faultproxy"
)

// What the viewer is given of a file, at the distance he really is from his boxes (2026-12-21). He opened a
// 5.9 MB log over a 60 ms link and stood looking at "Reading it": the read asked for one block and waited
// for it, so the 2 MiB the viewer shows was 64 round trips. Read the way a download reads, it is a handful.
// The bytes are checked as well as the time, so a fast read of the wrong bytes cannot pass.
func TestTheViewerReadsAtADistanceInAFewRoundTrips(t *testing.T) {
	r, box := withFiles(t)
	want := writeOnTheBox(t, box, "far.log", 3<<20)
	r.proxy.Set(faultproxy.Faults{Delay: 30 * time.Millisecond})
	t.Cleanup(func() { r.proxy.Set(faultproxy.Faults{}) })

	began := time.Now()
	ask(t, r, map[string]any{"id": 91, "do": "read", "path": "/far.log"})
	ps := pages(r.wait("the read to end", ended(91)), 91)
	took := time.Since(began)

	var got []byte
	more := false
	for _, p := range ps {
		if e, ok := p["error"]; ok && e != "" {
			t.Fatalf("the read failed: %v", e)
		}
		if d, ok := p["data"].(string); ok {
			b, err := base64.StdEncoding.DecodeString(d)
			if err != nil {
				t.Fatal(err)
			}
			got = append(got, b...)
		}
		if p["more"] == true {
			more = true
		}
	}
	if len(got) != readCap || !bytes.Equal(got, want[:readCap]) || !more {
		t.Fatalf("the viewer was given %d bytes (want the first %d, exactly), more=%v", len(got), readCap, more)
	}
	// 60 ms a round trip: one block at a time was 64 of them, near four seconds. Many at once is a few.
	if took > 1500*time.Millisecond {
		t.Fatalf("2 MiB at 60 ms a round trip took %v: it is being read a block at a time", took)
	}
	t.Logf("2 MiB for the viewer at 60 ms a round trip: %v", took.Round(time.Millisecond))
}
