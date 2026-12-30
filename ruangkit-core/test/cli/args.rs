use super::*;

#[test]
fn argument_helpers_and_secret_file_permissions_are_strict() {
    let owned = |args: &[&str]| -> Vec<String> { args.iter().map(|arg| arg.to_string()).collect() };
    let args = owned(&["--name", "read-token", "--flag", "--inline=value", "-5"]);
    let parsed = ParsedArgs::parse(&args, &["--name", "--inline"], &["--flag"]).unwrap();
    assert_eq!(parsed.value("--name"), Some("read-token"));
    assert_eq!(parsed.value("--inline"), Some("value"));
    assert_eq!(parsed.value("--missing"), None);
    assert!(parsed.has("--flag"));
    assert!(!parsed.has("--other"));
    assert_eq!(parsed.positionals, vec!["-5".to_string()]);
    for invalid in [
        owned(&["--name"]),
        owned(&["--name", "--flag"]),
        owned(&["--name", "one", "--name", "two"]),
        owned(&["--flag", "--flag"]),
        owned(&["--flag=true"]),
        owned(&["--unknown"]),
        owned(&["--name="]),
        owned(&["--help"]),
    ] {
        let error = ParsedArgs::parse(&invalid, &["--name"], &["--flag"]).unwrap_err();
        assert!(error.downcast_ref::<crate::cli::UsageError>().is_some());
    }
    let separated = owned(&["--", "--flag", "-1"]);
    let positional = ParsedArgs::parse(&separated, &[], &["--flag"]).unwrap();
    assert_eq!(
        positional.positionals,
        vec!["--flag".to_string(), "-1".to_string()]
    );

    let dir = tempfile::tempdir().unwrap();
    let private = dir.path().join("credential");
    fs::write(&private, "secret\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).unwrap();
    }
    assert_eq!(read_secret_file(&private).unwrap(), "secret");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&private, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_secret_file(&private).is_err());
        fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).unwrap();
    }
    let link = dir.path().join("link");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&private, &link).unwrap();
        assert!(read_secret_file(&link).is_err());
    }
}

#[test]
fn standalone_env_option_is_extracted_and_rejects_invalid_forms() {
    let (path, rest) = extract_env_arg(&[
        "devices".into(),
        "list".into(),
        "--env=/tmp/core.env".into(),
    ])
    .unwrap();
    assert_eq!(path.as_deref(), Some(Path::new("/tmp/core.env")));
    assert_eq!(rest, vec!["devices", "list"]);
    let (path, rest) =
        extract_env_arg(&["--env".into(), "/tmp/x.env".into(), "status".into()]).unwrap();
    assert_eq!(path.as_deref(), Some(Path::new("/tmp/x.env")));
    assert_eq!(rest, vec!["status"]);
    for invalid in [
        vec!["--env".to_string()],
        vec!["--env".into(), "--flag".into()],
        vec!["--env=a".into(), "--env=b".into()],
        vec!["--env=".into()],
    ] {
        let error = extract_env_arg(&invalid).unwrap_err();
        assert!(error.downcast_ref::<crate::cli::UsageError>().is_some());
    }
}
