use super::tuya_command;

fn args(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

#[tokio::test]
async fn tuya_cli_prints_help() {
    let mut out = Vec::new();
    let mut err = Vec::new();
    tuya_command(&args(&["help"]), &mut out, &mut err)
        .await
        .unwrap();
    let text = String::from_utf8(out).unwrap();
    assert!(text.contains("tuya cloud-sync"));
    assert!(text.contains("tuya connect"));
    assert!(text.contains("tuya dps"));
    assert!(err.is_empty());
}

#[tokio::test]
async fn tuya_cli_rejects_invalid_arguments_before_http() {
    let mut out = Vec::new();
    let mut err = Vec::new();
    let missing = tuya_command(&args(&[]), &mut out, &mut err).await;
    assert!(missing.is_err());
    assert!(missing
        .unwrap_err()
        .downcast_ref::<crate::cli::UsageError>()
        .is_some());

    let no_ip = tuya_command(&args(&["connect", "dev_1234"]), &mut out, &mut err).await;
    assert!(no_ip
        .unwrap_err()
        .downcast_ref::<crate::cli::UsageError>()
        .is_some());

    let bad_ver = tuya_command(
        &args(&[
            "connect",
            "dev_1234",
            "--ip",
            "192.168.10.50",
            "--version",
            "9.9",
        ]),
        &mut out,
        &mut err,
    )
    .await;
    assert!(bad_ver
        .unwrap_err()
        .downcast_ref::<crate::cli::UsageError>()
        .is_some());

    let bad_dp = tuya_command(&args(&["dps", "dev_1234", "0", "true"]), &mut out, &mut err).await;
    assert!(bad_dp
        .unwrap_err()
        .downcast_ref::<crate::cli::UsageError>()
        .is_some());

    let bad_json = tuya_command(
        &args(&["dps", "dev_1234", "201", "{bad"]),
        &mut out,
        &mut err,
    )
    .await;
    assert!(bad_json
        .unwrap_err()
        .downcast_ref::<crate::cli::UsageError>()
        .is_some());
}

#[tokio::test]
async fn tuya_cli_help_and_new_namespaced_arguments_validate_before_http() {
    let mut out = Vec::new();
    let mut err = Vec::new();
    tuya_command(&args(&["help"]), &mut out, &mut err)
        .await
        .unwrap();
    let help = String::from_utf8(out).unwrap();
    assert!(help.contains("tuya local status"));
    assert!(help.contains("tuya local ir learn"));
    assert!(help.contains("tuya local ir export"));
    assert!(help.contains("tuya local ir import"));
    assert!(help.contains("tuya cloud configure"));
    assert!(help.contains("tuya cloud refresh"));
    assert!(help.contains("tuya cloud verify"));
    assert!(help.contains("--import-cloud-key"));
    assert!(help.contains("never a plaintext argument"));
    for bad in [
        vec![
            "local",
            "ir",
            "learn",
            "bad-id",
            "--remote",
            "AC",
            "--command",
            "Power",
        ],
        vec!["local", "ir", "send", "bad-id"],
        vec!["local", "ir", "delete", "bad-id"],
        vec![
            "local",
            "ir",
            "learn",
            "d_0123456789abcdef01234567",
            "--remote",
            "AC",
            "--command",
            "Power",
            "--timeout",
            "2",
        ],
        vec!["cloud", "configure"],
        vec!["cloud", "refresh"],
        vec!["cloud", "refresh", "bad-id"],
        vec!["cloud", "verify", "extra"],
        vec!["cloud", "sync", "--bogus"],
        vec!["local", "ir", "export", "bad-id", "--output", "/tmp/x"],
        vec!["local", "ir", "export", "d_0123456789abcdef01234567"],
        vec![
            "local",
            "ir",
            "import",
            "d_0123456789abcdef01234567",
            "--input",
            "/tmp/missing",
            "--on-conflict",
            "bad",
        ],
        vec!["local", "disconnect", "bad\nid"],
        vec!["local", "discover", "--unknown-flag", "x"],
    ] {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let result = tuya_command(&args(&bad), &mut out, &mut err).await;
        assert!(
            result.is_err(),
            "expected usage/runtime rejection for {bad:?}"
        );
    }
}

#[test]
fn ir_export_file_writer_is_atomic_no_clobber_private_and_cleans_temp_files() {
    use std::fs;
    use std::sync::{Arc, Barrier};
    use std::time::{SystemTime, UNIX_EPOCH};

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("rk-ir-export-{}-{unique}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let target = dir.join("library.json");
    super::ir_ops::write_atomic_private(&target, b"first", false).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"first");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    let error = super::ir_ops::write_atomic_private(&target, b"second", false).unwrap_err();
    assert!(error.to_string().contains("already exists"));
    assert_eq!(fs::read(&target).unwrap(), b"first");
    super::ir_ops::write_atomic_private(&target, b"third", true).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"third");
    let leftovers = |dir: &std::path::Path| -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.contains(".tmp-"))
            .collect()
    };
    assert!(leftovers(&dir).is_empty());

    // Concurrent no-force writers must not clobber each other or leak temp files.
    let raced = dir.join("raced.json");
    let barrier = Arc::new(Barrier::new(2));
    let mut handles = Vec::new();
    for index in 0..2u8 {
        let barrier = Arc::clone(&barrier);
        let raced = raced.clone();
        handles.push(std::thread::spawn(move || {
            barrier.wait();
            super::ir_ops::write_atomic_private(
                &raced,
                if index == 0 { b"alpha" } else { b"beta" },
                false,
            )
        }));
    }
    let results: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(results.iter().filter(|result| result.is_err()).count(), 1);
    let content = fs::read(&raced).unwrap();
    assert!(content == b"alpha" || content == b"beta");
    assert!(leftovers(&dir).is_empty());

    // Failed forced finalize must clean its temporary file.
    let destination_dir = dir.join("destination-is-directory");
    fs::create_dir(&destination_dir).unwrap();
    assert!(super::ir_ops::write_atomic_private(&destination_dir, b"data", true).is_err());
    assert!(leftovers(&dir).is_empty());
    fs::remove_dir_all(&dir).unwrap();
}
