//go:build !unix

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// Process groups are not used on this platform: the production target is
// Linux; this exists so the host build (tests) compiles.
func setProcessGroup(cmd *exec.Cmd) {}

func killProcessGroup(pid int) error {
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Signal(syscall.SIGTERM)
}
