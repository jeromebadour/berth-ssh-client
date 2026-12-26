//go:build !windows

package main

// hardenThisProcess is where the key process asks the system to make itself a harder thing to read into
// (plan B9). Only Windows has anything to ask for here, and only Windows is what Berth ships to: on anything
// else this is a no-op that says so, rather than a silence that could be mistaken for a system that refused.
func hardenThisProcess() []string {
	return []string{"nothing asked for: this system has no process protections Berth uses"}
}
