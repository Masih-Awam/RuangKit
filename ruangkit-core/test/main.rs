use super::*;

#[test]
fn clap_preserves_env_service_and_setup_argument_forms() {
    assert!(
        Cli::try_parse_from(["ruangkit-core", "env", "get", "--reveal", "CORE_AUTH_TOKEN"]).is_ok()
    );
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "env",
        "set",
        "--env",
        "/tmp/core.env",
        "CORE_NAME=Test"
    ])
    .is_ok());
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "service",
        "install",
        "--env",
        "/tmp/core.env"
    ])
    .is_ok());
    assert!(
        Cli::try_parse_from(["ruangkit-core", "service-run", "--env", "/tmp/core.env"]).is_ok()
    );
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "setup",
        "--env",
        "/tmp/core.env",
        "--cloud-mqtt",
        "mqtts://broker.test:8883"
    ])
    .is_ok());
}

#[test]
fn clap_accepts_standalone_command_forms() {
    for args in [
        vec!["ruangkit-core", "devices", "list"],
        vec![
            "ruangkit-core",
            "devices",
            "command",
            "d_0123456789abcdef01234567",
            "power",
            "true",
        ],
        vec!["ruangkit-core", "integration", "status"],
        vec!["ruangkit-core", "tokens", "list"],
        vec!["ruangkit-core", "identity", "show"],
    ] {
        assert!(Cli::try_parse_from(args).is_ok());
    }
}
