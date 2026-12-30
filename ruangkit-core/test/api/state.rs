#[test]
fn console_rejects_shell_and_applescript_metacharacters() {
    assert!(super::safe_console_command("status"));
    assert!(super::safe_console_command("?"));
    assert!(super::safe_console_command("logs tuya error 20"));
    assert!(!super::safe_console_command("status; touch /tmp/pwned"));
    assert!(!super::safe_console_command(
        "osascript -e 'do shell script id'"
    ));
    assert!(!super::safe_console_command("db read core_logs $(id)"));
}
