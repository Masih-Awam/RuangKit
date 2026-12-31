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
