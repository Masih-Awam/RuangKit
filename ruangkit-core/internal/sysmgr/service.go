package sysmgr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// ServiceStatus describes the current state of a native OS background service.
type ServiceStatus struct {
	Name      string
	Manager   string // systemd | launchd | windows-task
	Installed bool
	Running   bool
	Detail    string
}

// ServiceSpec defines a native daemon managed without Docker.
type ServiceSpec struct {
	Name        string
	Description string
	ExecPath    string
	Args        []string
	WorkDir     string
	EnvFile     string
	LogFile     string
}

// CoreServiceSpec builds the native OS service spec for ruangkit-core serve.
func CoreServiceSpec(layout Layout) ServiceSpec {
	execPath := layout.BinaryPath
	if _, err := os.Stat(execPath); err != nil {
		execPath = layout.CurrentExecutable()
	}
	return ServiceSpec{
		Name:        "ruangkit-core",
		Description: "RuangKitCore Headless Edge IoT Gateway",
		ExecPath:    execPath,
		Args:        []string{"serve"},
		WorkDir:     layout.DataDir,
		EnvFile:     layout.EnvPath,
		LogFile:     filepath.Join(layout.LogsDir, "ruangkit-core.log"),
	}
}

// ServiceManagerName returns the active OS service backend name.
func ServiceManagerName() string {
	switch runtime.GOOS {
	case "darwin":
		return "launchd"
	case "windows":
		return "windows-task"
	default:
		return "systemd"
	}
}

func runCmd(ctx context.Context, name string, args ...string) (string, error) {
	cCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cCtx, name, args...)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func systemdUnitPath(layout Layout, name string) string {
	if layout.IsRoot {
		return filepath.Join("/etc/systemd/system", name+".service")
	}
	return filepath.Join(layout.HomeDir, ".config", "systemd", "user", name+".service")
}

func launchdPlistPath(layout Layout, name string) string {
	label := "io.ruangkit." + name
	if layout.IsRoot {
		return filepath.Join("/Library/LaunchDaemons", label+".plist")
	}
	return filepath.Join(layout.HomeDir, "Library", "LaunchAgents", label+".plist")
}

func windowsTaskName(name string) string {
	return "RuangKit-" + name
}

// InstallService installs and starts a native OS service for Linux (systemd), macOS (launchd), or Windows (Scheduled Task).
func InstallService(ctx context.Context, layout Layout, spec ServiceSpec) (string, error) {
	if err := layout.EnsureDirs(); err != nil {
		return "", err
	}
	switch runtime.GOOS {
	case "darwin":
		return installLaunchd(ctx, layout, spec)
	case "windows":
		return installWindowsTask(ctx, layout, spec)
	default:
		return installSystemd(ctx, layout, spec)
	}
}

// UninstallService stops and removes a native OS service.
func UninstallService(ctx context.Context, layout Layout, name string) (string, error) {
	switch runtime.GOOS {
	case "darwin":
		plist := launchdPlistPath(layout, name)
		_, _ = runCmd(ctx, "launchctl", "unload", "-w", plist)
		_ = os.Remove(plist)
		return "Removed launchd service " + name, nil
	case "windows":
		task := windowsTaskName(name)
		_, _ = runCmd(ctx, "schtasks", "/End", "/TN", task)
		out, err := runCmd(ctx, "schtasks", "/Delete", "/TN", task, "/F")
		if err != nil {
			return out, fmt.Errorf("remove windows task: %w (%s)", err, out)
		}
		return "Removed Windows service task " + task, nil
	default:
		args := []string{}
		if !layout.IsRoot {
			args = append(args, "--user")
		}
		_, _ = runCmd(ctx, "systemctl", append(args, "disable", "--now", name+".service")...)
		_ = os.Remove(systemdUnitPath(layout, name))
		_, _ = runCmd(ctx, "systemctl", append(args, "daemon-reload")...)
		return "Removed systemd service " + name, nil
	}
}

// ControlService runs start, stop, or restart on a native OS service.
func ControlService(ctx context.Context, layout Layout, name, action string) (string, error) {
	switch action {
	case "start", "stop", "restart":
	default:
		return "", fmt.Errorf("unsupported service action %q", action)
	}

	switch runtime.GOOS {
	case "darwin":
		plist := launchdPlistPath(layout, name)
		if _, err := os.Stat(plist); err != nil {
			return "", fmt.Errorf("service %s not installed (%s)", name, plist)
		}
		switch action {
		case "start":
			out, err := runCmd(ctx, "launchctl", "load", "-w", plist)
			return out, err
		case "stop":
			out, err := runCmd(ctx, "launchctl", "unload", "-w", plist)
			return out, err
		case "restart":
			_, _ = runCmd(ctx, "launchctl", "unload", plist)
			out, err := runCmd(ctx, "launchctl", "load", "-w", plist)
			return out, err
		}
	case "windows":
		task := windowsTaskName(name)
		switch action {
		case "start":
			return runCmd(ctx, "schtasks", "/Run", "/TN", task)
		case "stop":
			return runCmd(ctx, "schtasks", "/End", "/TN", task)
		case "restart":
			_, _ = runCmd(ctx, "schtasks", "/End", "/TN", task)
			time.Sleep(500 * time.Millisecond)
			return runCmd(ctx, "schtasks", "/Run", "/TN", task)
		}
	default:
		args := []string{}
		if !layout.IsRoot {
			args = append(args, "--user")
		}
		args = append(args, action, name+".service")
		out, err := runCmd(ctx, "systemctl", args...)
		if err != nil {
			return out, fmt.Errorf("systemctl %s %s: %w (%s)", action, name, err, out)
		}
		return fmt.Sprintf("systemctl %s %s ok", action, name), nil
	}
	return "", nil
}

// GetServiceStatus inspects whether a native OS service is installed and running.
func GetServiceStatus(ctx context.Context, layout Layout, name string) ServiceStatus {
	st := ServiceStatus{
		Name:    name,
		Manager: ServiceManagerName(),
	}
	switch runtime.GOOS {
	case "darwin":
		plist := launchdPlistPath(layout, name)
		if _, err := os.Stat(plist); err == nil {
			st.Installed = true
			label := "io.ruangkit." + name
			out, err := runCmd(ctx, "launchctl", "list", label)
			if err == nil && !strings.Contains(strings.ToLower(out), "could not find") {
				st.Running = true
				st.Detail = "launchd active"
			} else {
				st.Detail = "installed (stopped)"
			}
		} else {
			st.Detail = "not installed"
		}
	case "windows":
		task := windowsTaskName(name)
		out, err := runCmd(ctx, "schtasks", "/Query", "/TN", task, "/FO", "LIST")
		if err == nil {
			st.Installed = true
			lower := strings.ToLower(out)
			if strings.Contains(lower, "running") {
				st.Running = true
				st.Detail = "running"
			} else {
				st.Detail = "ready (stopped)"
			}
		} else {
			st.Detail = "not installed"
		}
	default:
		unit := systemdUnitPath(layout, name)
		if _, err := os.Stat(unit); err == nil {
			st.Installed = true
		}
		args := []string{}
		if !layout.IsRoot {
			args = append(args, "--user")
		}
		args = append(args, "is-active", name+".service")
		out, err := runCmd(ctx, "systemctl", args...)
		if err == nil && strings.TrimSpace(out) == "active" {
			st.Installed = true
			st.Running = true
			st.Detail = "active (systemd)"
		} else if st.Installed {
			st.Detail = strings.TrimSpace(out)
			if st.Detail == "" {
				st.Detail = "inactive"
			}
		} else {
			st.Detail = "not installed"
		}
	}
	return st
}

func installSystemd(ctx context.Context, layout Layout, spec ServiceSpec) (string, error) {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "", errors.New("systemctl not found on this Linux host; start daemon directly via `ruangkit-core serve`")
	}
	unitPath := systemdUnitPath(layout, spec.Name)
	if err := os.MkdirAll(filepath.Dir(unitPath), 0o755); err != nil {
		return "", err
	}

	execParts := append([]string{spec.ExecPath}, spec.Args...)
	quotedExec := make([]string, 0, len(execParts))
	for _, p := range execParts {
		if strings.ContainsAny(p, " \t\"") {
			quotedExec = append(quotedExec, fmt.Sprintf("%q", p))
		} else {
			quotedExec = append(quotedExec, p)
		}
	}

	var b strings.Builder
	b.WriteString("[Unit]\n")
	b.WriteString("Description=" + spec.Description + "\n")
	b.WriteString("After=network-online.target\n")
	b.WriteString("Wants=network-online.target\n\n")
	b.WriteString("[Service]\n")
	b.WriteString("Type=simple\n")
	b.WriteString("WorkingDirectory=" + spec.WorkDir + "\n")
	if spec.EnvFile != "" {
		b.WriteString("EnvironmentFile=-" + spec.EnvFile + "\n")
	}
	b.WriteString("ExecStart=" + strings.Join(quotedExec, " ") + "\n")
	b.WriteString("Restart=always\n")
	b.WriteString("RestartSec=3\n\n")
	b.WriteString("[Install]\n")
	if layout.IsRoot {
		b.WriteString("WantedBy=multi-user.target\n")
	} else {
		b.WriteString("WantedBy=default.target\n")
	}

	if err := os.WriteFile(unitPath, []byte(b.String()), 0o644); err != nil {
		return "", err
	}

	baseArgs := []string{}
	if !layout.IsRoot {
		baseArgs = append(baseArgs, "--user")
	}
	if out, err := runCmd(ctx, "systemctl", append(baseArgs, "daemon-reload")...); err != nil {
		return out, fmt.Errorf("systemctl daemon-reload: %w (%s)", err, out)
	}
	if out, err := runCmd(ctx, "systemctl", append(baseArgs, "enable", "--now", spec.Name+".service")...); err != nil {
		return out, fmt.Errorf("systemctl enable --now: %w (%s)", err, out)
	}
	return "Installed & started systemd service: " + unitPath, nil
}

func xmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;", "'", "&apos;")
	return r.Replace(s)
}

func installLaunchd(ctx context.Context, layout Layout, spec ServiceSpec) (string, error) {
	plistPath := launchdPlistPath(layout, spec.Name)
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		return "", err
	}
	label := "io.ruangkit." + spec.Name

	var argsXML strings.Builder
	argsXML.WriteString("    <string>" + xmlEscape(spec.ExecPath) + "</string>\n")
	for _, a := range spec.Args {
		argsXML.WriteString("    <string>" + xmlEscape(a) + "</string>\n")
	}

	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
%s  </array>
  <key>WorkingDirectory</key>
  <string>%s</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>%s</string>
  <key>StandardErrorPath</key>
  <string>%s</string>
</dict>
</plist>
`, xmlEscape(label), argsXML.String(), xmlEscape(spec.WorkDir), xmlEscape(spec.LogFile), xmlEscape(spec.LogFile))

	if err := os.WriteFile(plistPath, []byte(plist), 0o644); err != nil {
		return "", err
	}
	_, _ = runCmd(ctx, "launchctl", "unload", plistPath)
	out, err := runCmd(ctx, "launchctl", "load", "-w", plistPath)
	if err != nil {
		return out, fmt.Errorf("launchctl load: %w (%s)", err, out)
	}
	return "Installed & started launchd agent: " + plistPath, nil
}

func installWindowsTask(ctx context.Context, layout Layout, spec ServiceSpec) (string, error) {
	task := windowsTaskName(spec.Name)
	// Write a tiny .cmd wrapper inside DataDir so working directory and log redirection work reliably.
	wrapper := filepath.Join(layout.DataDir, spec.Name+"-service.cmd")
	cmdParts := make([]string, 0, len(spec.Args)+1)
	cmdParts = append(cmdParts, `"`+spec.ExecPath+`"`)
	for _, a := range spec.Args {
		cmdParts = append(cmdParts, `"`+a+`"`)
	}
	script := fmt.Sprintf("@echo off\r\ncd /d \"%s\"\r\n%s >> \"%s\" 2>&1\r\n",
		spec.WorkDir, strings.Join(cmdParts, " "), spec.LogFile)
	if err := os.WriteFile(wrapper, []byte(script), 0o640); err != nil {
		return "", err
	}

	out, err := runCmd(ctx, "schtasks",
		"/Create",
		"/SC", "ONLOGON",
		"/TN", task,
		"/TR", wrapper,
		"/F",
	)
	if err != nil {
		return out, fmt.Errorf("create Windows scheduled task: %w (%s)", err, out)
	}
	_, _ = runCmd(ctx, "schtasks", "/Run", "/TN", task)
	return "Installed & started Windows task: " + task, nil
}
