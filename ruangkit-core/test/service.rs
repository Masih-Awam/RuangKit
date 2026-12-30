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
    assert_eq!(calls.lock().unwrap().len(), 2);
    assert_eq!(calls.lock().unwrap()[0].0, "sc.exe");
    assert!(calls.lock().unwrap()[0]
        .1
        .iter()
        .any(|arg| arg.contains("Program Files")
            && arg.contains("service-run")
            && arg.contains("--env")));
    assert!(service_action(Platform::Windows, "unknown", &runner).is_err());
    assert_eq!(systemd_escape(Path::new("/tmp/a b%")), "/tmp/a\\x20b%%");
}

#[test]
fn macos_service_writes_launchd_agent_and_uses_structured_launchctl_args() {
    let directory = tempfile::tempdir().unwrap();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner = MockRunner(calls.clone());
    let exe = Path::new("/Applications/RuangKit/Core \"Edge\".app/Contents/MacOS/ruangkit-core");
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

#[test]
fn service_resolves_relative_env_paths_and_sets_unit_working_directory() {
    let cwd = Path::new("/srv/ruangkit");
    assert_eq!(
        resolve_env_path(PathBuf::from(".env"), cwd),
        PathBuf::from("/srv/ruangkit/.env")
    );
    assert_eq!(
        resolve_env_path(PathBuf::from("/etc/ruangkit-core.env"), cwd),
        PathBuf::from("/etc/ruangkit-core.env")
    );
    let body = linux_unit_body(
        Path::new("/usr/local/bin/ruangkit-core"),
        Path::new("/srv/ruangkit/.env"),
    );
    assert!(body.contains("WorkingDirectory=/srv/ruangkit\n"));
    assert!(body.contains("Environment=RUANGKIT_ENV_PATH=/srv/ruangkit/.env\n"));
    assert!(body.contains("ExecStart=/usr/local/bin/ruangkit-core serve\n"));
}
