//go:build windows

package main

import (
	"fmt"
	"syscall"
	"unsafe"
)

// What the key process asks Windows for about its own memory (plan B9). It holds the unlocked list and the
// key that seals it, so the things worth asking for are the ones that keep other code out of this process:
// nothing new may become executable inside it, the legacy hooks that load a DLL into any window-owning
// process are off, and no image may be loaded from a network place or a low-integrity one.
//
// These are asked for by this process about itself, after it has started and before it has been given any
// password, so nothing secret is in memory yet if a call brings the process down.
//
// Every one of them is best-effort on purpose. A system that refuses, or an older Windows that does not know
// the policy, must never stop the key process: without the key process he cannot sign in to any box he owns,
// and a protection that locks him out is worse than no protection. What each call answered is returned and
// said in the hello, so a refusal is visible rather than assumed.
// These numbers are the position of each policy in the PROCESS_MITIGATION_POLICY enum in winnt.h, counted
// from zero in declaration order, not a value anyone may pick. Written out in full here because one of them
// was once guessed from the name's place in a list and shipped as 3, which is StrictHandleCheck: that one
// ends the process on any invalid handle, so the key process would have died on a handle it never owned.
//
//	0 DEP, 1 ASLR, 2 DynamicCode, 3 StrictHandleCheck, 4 SystemCallDisable, 5 MitigationOptionsMask,
//	6 ExtensionPointDisable, 7 ControlFlowGuard, 8 Signature, 9 FontDisable, 10 ImageLoad
const (
	processDynamicCodePolicy           = 2
	processExtensionPointDisablePolicy = 6
	processImageLoadPolicy             = 10
)

func hardenThisProcess() []string {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	set := kernel32.NewProc("SetProcessMitigationPolicy")
	if err := set.Find(); err != nil {
		return []string{"this Windows has no SetProcessMitigationPolicy: " + err.Error()}
	}

	// Each policy is a struct of bit flags, and every one of them is one DWORD wide. The bits are set by
	// their own position so that what is asked for is readable here rather than a magic number.
	asked := []struct {
		name   string
		policy uintptr
		flags  uint32
	}{
		// ProhibitDynamicCode: nothing in this process may make new executable memory or change what is.
		{"no dynamic code", processDynamicCodePolicy, 1 << 0},
		// DisableExtensionPoints: the legacy ways a DLL gets itself loaded into another process are off.
		{"no extension points", processExtensionPointDisablePolicy, 1 << 0},
		// NoRemoteImages and NoLowMandatoryLabelImages: no DLL from a network place or a low-integrity one.
		{"no images from elsewhere", processImageLoadPolicy, 1<<0 | 1<<1},
	}

	said := make([]string, 0, len(asked))
	for _, a := range asked {
		flags := a.flags
		r, _, err := set.Call(a.policy, uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags))
		if r == 0 {
			said = append(said, fmt.Sprintf("%s: refused (%v)", a.name, err))
			continue
		}
		said = append(said, a.name+": on")
	}
	return said
}
