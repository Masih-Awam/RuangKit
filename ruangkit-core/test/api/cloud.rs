#[test]
fn cloud_credentials_reuse_only_on_same_broker_and_fail_closed_on_bad_ciphertext() {
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let username = secrets.encrypt("broker-user").unwrap();
    let password = secrets.encrypt("broker-pass").unwrap();
    assert_eq!(
        super::resolve_cloud_credentials(true, Some((&username, &password)), "", "", &secrets)
            .unwrap(),
        ("broker-user".to_owned(), "broker-pass".to_owned())
    );
    assert_eq!(
        super::resolve_cloud_credentials(false, Some((&username, &password)), "", "", &secrets)
            .unwrap(),
        (String::new(), String::new())
    );
    assert!(
        super::resolve_cloud_credentials(true, Some(("rksec:v1:bad", "")), "", "", &secrets)
            .is_err()
    );
}
