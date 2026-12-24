//! Native service management through explicit platform commands. All command
//! arguments are passed directly to `Command`; no shell is involved.
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Output},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Platform {
    Linux,
    MacOS,
    Windows,
}

pub trait CommandRunner {
    fn run(&self, program: &str, args: &[String]) -> io::Result<Output>;
}

pub struct NativeRunner;
impl CommandRunner for NativeRunner {
    fn run(&self, program: &str, args: &[String]) -> io::Result<Output> {
        Command::new(program).args(args).output()
    }
}

pub fn run_service_action(action: &str) -> Result<String, String> {
    let platform = if cfg!(windows) {
        Platform::Windows
    } else if cfg!(target_os = "linux") {
        Platform::Linux
    } else if cfg!(target_os = "macos") {
        Platform::MacOS
    } else {
        return Err(
            "native service management is supported on Linux/systemd, macOS/launchd, and Windows"
                .into(),
        );
    };
    let runner = NativeRunner;
    service_action(platform, action, &runner)
}

pub fn service_action(
    platform: Platform,
    action: &str,
    runner: &dyn CommandRunner,
) -> Result<String, String> {
    if !matches!(
        action,
        "install" | "uninstall" | "start" | "stop" | "restart" | "status"
    ) {
        return Err(
            "service action must be install, uninstall, start, stop, restart, or status".into(),
        );
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let env_path = std::env::var_os("RUANGKIT_ENV_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".env"));
    match platform {
        Platform::Linux => linux_service(action, &exe, &env_path, runner),
        Platform::MacOS => {
            let home = std::env::var_os("HOME")
                .map(PathBuf::from)
                .ok_or("HOME is required for launchd user service")?;
            macos_service(action, &exe, &env_path, &home, runner)
        }
        Platform::Windows => windows_service(action, &exe, &env_path, runner),
    }
}

pub fn run_addon_action(action: &str, name: &str) -> Result<String, String> {
    if name.trim().is_empty() && matches!(action, "list" | "status") {
        if !cfg!(target_os = "linux") {
            return Err("native addon inventory is supported only on Linux/systemd".into());
        }
        let runner = NativeRunner;
        let mut statuses = Vec::new();
        for id in ["mosquitto", "zigbee2mqtt", "cloudflared"] {
            let output = runner
                .run(
                    "systemctl",
                    &[
                        "--user".into(),
                        "is-active".into(),
                        format!("ruangkit-{id}.service"),
                    ],
                )
                .map_err(|e| e.to_string())?;
            let state = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            statuses.push(format!(
                "{id}: {}",
                if state.is_empty() {
                    "not-installed"
                } else {
                    &state
                }
            ));
        }
        return Ok(statuses.join("\n"));
    }
    let id = match name {
        "mosquitto" => "mosquitto",
        "zigbee2mqtt" => "zigbee2mqtt",
        "cloudflared" => "cloudflared",
        _ => return Err("addon must be mosquitto, zigbee2mqtt, or cloudflared".into()),
    };
    if !cfg!(target_os = "linux") {
        return Err("native addon management is supported only on Linux/systemd".into());
    }
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok_or("HOME/XDG_CONFIG_HOME is required")?;
    let unit_dir = config_home.join("systemd/user");
    let unit_file = unit_dir.join(format!("ruangkit-{id}.service"));
    let runner = NativeRunner;
    match action {
        "install" => {
            let (program, args) = match id {
                "mosquitto" => (
                    "/usr/sbin/mosquitto",
                    vec!["-c".to_owned(), "/etc/mosquitto/mosquitto.conf".to_owned()],
                ),
                "zigbee2mqtt" => (
                    "/usr/bin/node",
                    vec!["/opt/zigbee2mqtt/index.js".to_owned()],
                ),
                "cloudflared" => ("/usr/bin/cloudflared", vec!["tunnel".into(), "run".into()]),
                _ => unreachable!(),
            };
            if !Path::new(program).is_file() {
                return Err(format!("{id} executable is missing at {program}; install the package before registering its service"));
            }
            fs::create_dir_all(&unit_dir).map_err(|e| e.to_string())?;
            let args = std::iter::once(systemd_escape(Path::new(program)))
                .chain(args.iter().map(|arg| systemd_escape(Path::new(arg))))
                .collect::<Vec<_>>()
                .join(" ");
            let body = format!("[Unit]\nDescription=RuangKit {id}\nAfter=network-online.target\n\n[Service]\nExecStart={args}\nRestart=on-failure\nNoNewPrivileges=true\nPrivateTmp=true\n\n[Install]\nWantedBy=default.target\n");
            write_atomic(&unit_file, body.as_bytes()).map_err(|e| e.to_string())?;
            run_ok(
                &runner,
                "systemctl",
                &["--user".into(), "daemon-reload".into()],
            )?;
            run_ok(
                &runner,
                "systemctl",
                &[
                    "--user".into(),
                    "enable".into(),
                    "--now".into(),
                    format!("ruangkit-{id}.service"),
                ],
            )?;
            Ok(format!("Installed and started {id} user service"))
        }
        "start" | "stop" | "restart" | "status" => {
            let output = runner
                .run(
                    "systemctl",
                    &[
                        "--user".into(),
                        action.into(),
                        format!("ruangkit-{id}.service"),
                    ],
                )
                .map_err(|e| e.to_string())?;
            if action == "status" {
                Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
            } else {
                checked_output(output, "systemctl")?;
                Ok(format!("{id} {action} complete"))
            }
        }
        "update" => {
            let package = id;
            let output = runner
                .run(
                    "apt-get",
                    &[
                        "install".into(),
                        "--only-upgrade".into(),
                        "--assume-yes".into(),
                        package.into(),
                    ],
                )
                .map_err(|e| format!("run apt-get: {e}"))?;
            checked_output(output, "apt-get")?;
            let output = runner
                .run(
                    "systemctl",
                    &[
                        "--user".into(),
                        "restart".into(),
                        format!("ruangkit-{id}.service"),
                    ],
                )
                .map_err(|e| e.to_string())?;
            checked_output(output, "systemctl")?;
            Ok(format!("Updated {id} from the configured Linux package repository and restarted its service"))
        }
        "uninstall" | "remove" => {
            let _ = runner.run(
                "systemctl",
                &[
                    "--user".into(),
                    "disable".into(),
                    "--now".into(),
                    format!("ruangkit-{id}.service"),
                ],
            );
            fs::remove_file(&unit_file).map_err(|e| e.to_string())?;
            run_ok(
                &runner,
                "systemctl",
                &["--user".into(), "daemon-reload".into()],
            )?;
            Ok(format!("Removed {id} user service"))
        }
        _ => Err(
            "addon action must be list, install, start, stop, restart, update, or uninstall".into(),
        ),
    }
}

fn linux_service(
    action: &str,
    exe: &Path,
    env_path: &Path,
    runner: &dyn CommandRunner,
) -> Result<String, String> {
    validate_unit_values(&[exe, env_path])?;
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok_or("HOME/XDG_CONFIG_HOME is required for user service")?;
    validate_unit_values(&[&config_home])?;
    let unit_dir = config_home.join("systemd/user");
    let unit_file = unit_dir.join("ruangkit-core.service");
    if action == "install" {
        fs::create_dir_all(&unit_dir).map_err(|e| format!("create systemd unit directory: {e}"))?;
        let body = format!("[Unit]\nDescription=RuangKit Core\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart={} serve\nEnvironment=RUANGKIT_ENV_PATH={}\nRestart=on-failure\nRestartSec=3\nNoNewPrivileges=true\nPrivateTmp=true\n\n[Install]\nWantedBy=default.target\n", systemd_escape(exe), systemd_escape(env_path));
        write_atomic(&unit_file, body.as_bytes())
            .map_err(|e| format!("write service unit: {e}"))?;
        run_ok(
            runner,
            "systemctl",
            &["--user".into(), "daemon-reload".into()],
        )?;
        run_ok(
            runner,
            "systemctl",
            &[
                "--user".into(),
                "enable".into(),
                "--now".into(),
                "ruangkit-core.service".into(),
            ],
        )?;
        return Ok(format!("Installed user service {}", unit_file.display()));
    }
    if action == "uninstall" {
        let _ = runner.run(
            "systemctl",
            &[
                "--user".into(),
                "disable".into(),
                "--now".into(),
                "ruangkit-core.service".into(),
            ],
        );
        fs::remove_file(&unit_file).map_err(|e| format!("remove service unit: {e}"))?;
        run_ok(
            runner,
            "systemctl",
            &["--user".into(), "daemon-reload".into()],
        )?;
        return Ok("Removed RuangKit Core user service".into());
    }
    let verb = if action == "status" { "status" } else { action };
    let output = runner
        .run(
            "systemctl",
            &["--user".into(), verb.into(), "ruangkit-core.service".into()],
        )
        .map_err(|e| format!("run systemctl: {e}"))?;
    if action == "status" {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    checked_output(output, "systemctl")?;
    Ok(format!("Service {action} complete"))
}

fn windows_service(
    action: &str,
    exe: &Path,
    env_path: &Path,
    runner: &dyn CommandRunner,
) -> Result<String, String> {
    let service = "RuangKitCore";
    if action == "install" {
        let bin = format!("\"{}\" serve", exe.display());
        run_ok(
            runner,
            "sc.exe",
            &[
                "create".into(),
                service.into(),
                "binPath=".into(),
                bin,
                "start=".into(),
                "auto".into(),
                "DisplayName=".into(),
                "RuangKit Core".into(),
            ],
        )?;
        let registry = format!("HKLM\\SYSTEM\\CurrentControlSet\\Services\\{service}\\Parameters");
        run_ok(
            runner,
            "reg.exe",
            &[
                "add".into(),
                registry,
                "/v".into(),
                "Environment".into(),
                "/t".into(),
                "REG_MULTI_SZ".into(),
                "/d".into(),
                format!("RUANGKIT_ENV_PATH={}", env_path.display()),
                "/f".into(),
            ],
        )?;
        run_ok(runner, "sc.exe", &["start".into(), service.into()])?;
        return Ok("Installed and started Windows service RuangKitCore".into());
    }
    let args = match action {
        "uninstall" => vec!["delete".into(), service.into()],
        "status" => vec!["query".into(), service.into()],
        "start" | "stop" => vec![action.into(), service.into()],
        "restart" => {
            run_ok(runner, "sc.exe", &["stop".into(), service.into()])?;
            run_ok(runner, "sc.exe", &["start".into(), service.into()])?;
            return Ok("Service restart complete".into());
        }
        _ => unreachable!(),
    };
    let output = runner
        .run("sc.exe", &args)
        .map_err(|e| format!("run service control: {e}"))?;
    if action == "status" {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    checked_output(output, "sc.exe")?;
    Ok(format!("Service {action} complete"))
}

fn macos_service(
    action: &str,
    exe: &Path,
    env_path: &Path,
    home: &Path,
    runner: &dyn CommandRunner,
) -> Result<String, String> {
    validate_unit_values(&[exe, env_path, home])?;
    let label = "io.ruangkit.ruangkit-core";
    let plist = home.join("Library/LaunchAgents/ruangkit-core.plist");
    if action == "install" {
        let parent = plist.parent().ok_or("launchd plist has no parent")?;
        fs::create_dir_all(parent)
            .map_err(|error| format!("create LaunchAgents directory: {error}"))?;
        let body = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\n<key>Label</key><string>{label}</string>\n<key>ProgramArguments</key><array><string>{}</string><string>serve</string></array>\n<key>WorkingDirectory</key><string>{}</string>\n<key>EnvironmentVariables</key><dict><key>RUANGKIT_ENV_PATH</key><string>{}</string></dict>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n</dict></plist>\n",
            xml_escape(&exe.to_string_lossy()), xml_escape(&home.to_string_lossy()), xml_escape(&env_path.to_string_lossy())
        );
        write_atomic(&plist, body.as_bytes())
            .map_err(|error| format!("write launchd plist: {error}"))?;
        run_ok(
            runner,
            "launchctl",
            &["load".into(), "-w".into(), plist.display().to_string()],
        )?;
        return Ok(format!(
            "Installed and started launchd agent {}",
            plist.display()
        ));
    }
    if action == "uninstall" {
        let _ = runner.run(
            "launchctl",
            &["unload".into(), "-w".into(), plist.display().to_string()],
        );
        match fs::remove_file(&plist) {
            Ok(()) => return Ok("Removed RuangKit Core launchd agent".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok("RuangKit Core launchd agent was not installed".into())
            }
            Err(error) => return Err(format!("remove launchd plist: {error}")),
        }
    }
    let args = match action {
        "start" => vec!["load".into(), "-w".into(), plist.display().to_string()],
        "stop" => vec!["unload".into(), "-w".into(), plist.display().to_string()],
        "restart" => {
            let _ = runner.run("launchctl", &["unload".into(), plist.display().to_string()]);
            vec!["load".into(), "-w".into(), plist.display().to_string()]
        }
        "status" => vec!["list".into(), label.into()],
        _ => unreachable!(),
    };
    let output = runner
        .run("launchctl", &args)
        .map_err(|error| format!("run launchctl: {error}"))?;
    if action == "status" {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    checked_output(output, "launchctl")?;
    Ok(format!("Service {action} complete"))
}

fn validate_unit_values(paths: &[&Path]) -> Result<(), String> {
    if paths
        .iter()
        .any(|path| path.to_string_lossy().chars().any(char::is_control))
    {
        return Err("service unit paths must not contain control characters".into());
    }
    Ok(())
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn systemd_escape(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace(' ', "\\x20")
        .replace('%', "%%")
}

fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "unit path has no parent"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    use std::io::Write;
    file.write_all(contents)?;
    file.as_file().sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o644))?;
    }
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

fn run_ok(runner: &dyn CommandRunner, program: &str, args: &[String]) -> Result<(), String> {
    let output = runner
        .run(program, args)
        .map_err(|e| format!("run {program}: {e}"))?;
    checked_output(output, program)
}

fn checked_output(output: Output, program: &str) -> Result<(), String> {
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("{program} exited with status {}", output.status))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        os::unix::process::ExitStatusExt,
        sync::{Arc, Mutex},
    };
    type Calls = Arc<Mutex<Vec<(String, Vec<String>)>>>;
    struct MockRunner(Calls);
    impl CommandRunner for MockRunner {
        fn run(&self, program: &str, args: &[String]) -> io::Result<Output> {
            self.0
                .lock()
                .unwrap()
                .push((program.to_owned(), args.to_vec()));
            Ok(Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: b"active".to_vec(),
                stderr: vec![],
            })
        }
    }
    #[test]
    fn windows_service_commands_are_structured_and_status_is_returned() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let runner = MockRunner(calls.clone());
        assert!(windows_service(
            "install",
            Path::new("C:\\Program Files\\ruangkit-core.exe"),
            Path::new("C:\\RuangKit\\.env"),
            &runner
        )
        .is_ok());
        assert_eq!(calls.lock().unwrap().len(), 3);
        assert_eq!(calls.lock().unwrap()[0].0, "sc.exe");
        assert!(calls.lock().unwrap()[0]
            .1
            .iter()
            .any(|arg| arg.contains("Program Files")));
        assert!(service_action(Platform::Windows, "unknown", &runner).is_err());
        assert_eq!(systemd_escape(Path::new("/tmp/a b%")), "/tmp/a\\x20b%%");
    }

    #[test]
    fn macos_service_writes_launchd_agent_and_uses_structured_launchctl_args() {
        let directory = tempfile::tempdir().unwrap();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let runner = MockRunner(calls.clone());
        let exe =
            Path::new("/Applications/RuangKit/Core \"Edge\".app/Contents/MacOS/ruangkit-core");
        let env_path = directory.path().join(".env");
        let result = macos_service("install", exe, &env_path, directory.path(), &runner).unwrap();
        assert!(result.contains("launchd agent"));
        let plist = directory
            .path()
            .join("Library/LaunchAgents/ruangkit-core.plist");
        let body = fs::read_to_string(plist).unwrap();
        assert!(body.contains("io.ruangkit.ruangkit-core"));
        assert!(body.contains("Core &quot;Edge&quot;.app"));
        assert!(body.contains("RUANGKIT_ENV_PATH"));
        assert_eq!(calls.lock().unwrap()[0].0, "launchctl");
        assert_eq!(calls.lock().unwrap()[0].1[0..2], ["load", "-w"]);
        assert!(macos_service("status", exe, &env_path, directory.path(), &runner).is_ok());
    }

    #[test]
    fn service_unit_paths_reject_controls_and_windows_restart_uses_stop_then_start() {
        let invalid = Path::new("/tmp/ruangkit\nInjected=1");
        assert!(validate_unit_values(&[invalid]).is_err());
        let calls = Arc::new(Mutex::new(Vec::new()));
        let runner = MockRunner(calls.clone());
        windows_service("restart", Path::new("core.exe"), Path::new(".env"), &runner).unwrap();
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].1, ["stop", "RuangKitCore"]);
        assert_eq!(calls[1].1, ["start", "RuangKitCore"]);
    }
}
