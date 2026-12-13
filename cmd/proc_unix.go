//go:build !windows

package cmd

import (
	"os"
	"os/exec"
	"syscall"
	"time"
)

// setDetachAttrs sets SysProcAttr to detach the child process on Unix.
func setDetachAttrs(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true,
	}
}

// isProcessAlive checks whether a process is still running.
func isProcessAlive(proc *os.Process) bool {
	return proc.Signal(syscall.Signal(0)) == nil
}

// terminateProcess asks the daemon to shut down gracefully before forcing exit.
func terminateProcess(proc *os.Process) error {
	if !isProcessAlive(proc) {
		return nil
	}
	if err := proc.Signal(syscall.SIGTERM); err != nil {
		if !isProcessAlive(proc) {
			return nil
		}
		return proc.Kill()
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !isProcessAlive(proc) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !isProcessAlive(proc) {
		return nil
	}
	return proc.Kill()
}
