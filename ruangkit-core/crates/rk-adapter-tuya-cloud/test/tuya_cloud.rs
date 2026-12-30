fn local_test(base_url: String) -> TuyaCloudClient {
    TuyaCloudClient::build(
        "test-client".into(),
        SecretString::new("test-secret".into()),
        base_url,
        false,
    )
    .unwrap()
}

use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

async fn mock_server(responses: Vec<(u16, &'static str)>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        for (status, body) in responses {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let mut request = vec![0; 8192];
            let _ = stream.read(&mut request).await;
            let label = match status {
                200 => "OK",
                302 => "Found",
                429 => "Too Many Requests",
                _ => "Error",
            };
            let response = format!("HTTP/1.1 {status} {label}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    format!("http://{address}")
}

#[test]
fn signatures_bind_body_and_region_is_allowlisted() {
    let client =
        TuyaCloudClient::new("us", "client".into(), SecretString::new("secret".into())).unwrap();
    assert_ne!(
        client.sign("POST", "/v1.0/test", b"{}", "1", None, "n"),
        client.sign("POST", "/v1.0/test", b"{\"x\":1}", "1", None, "n")
    );
    assert!(
        TuyaCloudClient::new("xx", "client".into(), SecretString::new("secret".into())).is_err()
    );
    assert!(client.base_url.starts_with("https://"));
}

#[tokio::test]
async fn sync_fetches_token_device_status_and_caches_token() {
    let base = mock_server(vec![
            (200, r#"{"success":true,"result":{"access_token":"secret-token","expire_time":7200}}"#),
            (200, r#"{"success":true,"result":{"devices":[{"id":"d1","name":"Lamp","product_name":"bulb","local_key":"lk"}],"has_more":false}}"#),
            (200, r#"{"success":true,"result":[{"code":"switch","value":true}]}"#),
        ]).await;
    let client = local_test(base);
    let devices = client.sync_devices(None).await.unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].id, "d1");
    assert_eq!(devices[0].product_name, "bulb");
    assert!(devices[0].has_local_key);
    assert_eq!(devices[0].local_key(), "lk");
    assert!(!serde_json::to_string(&devices[0]).unwrap().contains("lk"));
    assert_eq!(devices[0].status[0].code, "switch");
    let cached = client.access_token().await.unwrap();
    assert_eq!(cached.as_str(), "secret-token");
}

#[tokio::test]
async fn sync_with_uid_falls_back_to_associated_devices_on_permission_error() {
    let base = mock_server(vec![
        (
            200,
            r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#,
        ),
        (
            200,
            r#"{"success":false,"code":1106,"msg":"permission deny"}"#,
        ),
        (
            200,
            r#"{"success":true,"result":{"devices":[{"id":"d2","name":"IR AC","category":"wnykq","local_key":"0123456789abcdef"}],"has_more":false}}"#,
        ),
        (200, r#"{"success":true,"result":[]}"#),
    ])
    .await;
    let client = local_test(base);
    let devices = client.sync_devices(Some("bad-uid")).await.unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].id, "d2");
    assert!(devices[0].has_local_key);
    assert_eq!(devices[0].local_key(), "0123456789abcdef");
    assert!(!serde_json::to_string(&devices[0])
        .unwrap()
        .contains("0123456789abcdef"));
}

#[tokio::test]
async fn rejects_redirects_unsuccessful_and_malformed_responses() {
    let base = mock_server(vec![(302, r#"{"success":true}"#)]).await;
    assert!(matches!(
        local_test(base).access_token().await,
        Err(TuyaCloudError::Status)
    ));
    let base = mock_server(vec![(200, "not-json")]).await;
    assert!(matches!(
        local_test(base).access_token().await,
        Err(TuyaCloudError::Response)
    ));
    assert!(encode_path_segment("../device").is_err());
    assert!(encode_path_segment("device\n").is_err());
}

#[tokio::test]
async fn posts_signed_control_commands() {
    let base = mock_server(vec![
        (
            200,
            r#"{"success":true,"result":{"access_token":"t","expire_time":3600}}"#,
        ),
        (200, r#"{"success":true,"result":true}"#),
    ])
    .await;
    let client = local_test(base);
    client
        .send_commands(
            "dev-1",
            &[TuyaCloudCommand {
                code: "switch_1".into(),
                value: Value::Bool(true),
            }],
        )
        .await
        .unwrap();
    assert!(client.send_commands("dev-1", &[]).await.is_err());
}

#[tokio::test]
async fn specification_fetch_parses_documented_shape_and_preserves_vendor_codes() {
    let base = mock_server(vec![
        (200, r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#),
        (
            200,
            r#"{"success":true,"result":{"category":"wnykq","functions":[{"code":"switch_1","type":"bool","values":"{}"}],"status":[{"code":"presence_state","type":"enum","values":"{\"range\":[\"none\",\"presence\"]}"}]}}"#,
        ),
    ])
    .await;
    let spec = local_test(base).fetch_specification("dev-1").await.unwrap();
    assert_eq!(spec.category, "wnykq");
    assert_eq!(spec.functions.len(), 1);
    assert_eq!(spec.functions[0].code, "switch_1");
    assert_eq!(spec.status[0].code, "presence_state");
    assert_eq!(spec.status[0].values["range"][1], "presence");

    let base = mock_server(vec![
        (
            200,
            r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#,
        ),
        (
            200,
            r#"{"success":false,"code":1106,"msg":"permission deny\ninjected SENTINEL_SECRET_TOKEN"}"#,
        ),
    ])
    .await;
    let error = local_test(base)
        .send_commands(
            "dev-1",
            &[TuyaCloudCommand {
                code: "switch_1".into(),
                value: Value::Bool(true),
            }],
        )
        .await
        .unwrap_err();
    assert_eq!(error.code(), "TUYA_CLOUD_PERMISSION_DENIED");
    assert_eq!(error.vendor_code(), Some(1106));
    assert!(!error.retryable());
    assert!(!error.safe_message().contains('\n'));
    assert!(!error.safe_message().contains("SENTINEL_SECRET_TOKEN"));
    assert!(!error.safe_message().contains("permission deny"));

    for (code, expected) in [
        (28841002, "TUYA_CLOUD_SUBSCRIPTION_EXPIRED"),
        (2009, "TUYA_CLOUD_VENDOR_ERROR"),
    ] {
        let body = format!(r#"{{"success":false,"code":{code},"msg":"vendor failure"}}"#);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for index in 0..2 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut request = vec![0; 8192];
                let _ = stream.read(&mut request).await;
                let response_body = if index == 0 {
                    r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#
                        .to_owned()
                } else {
                    body.clone()
                };
                let response = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}", response_body.len(), response_body);
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        let client = local_test(format!("http://{address}"));
        let error = client.fetch_status("dev-1").await.unwrap_err();
        assert_eq!(error.code(), expected);
        assert_eq!(error.vendor_code(), Some(code));
    }
}

#[tokio::test]
async fn command_false_or_invalid_result_is_rejected_without_uncertainty() {
    for result in ["false", "{}", "null", "\"ok\""] {
        let body = format!(r#"{{"success":true,"result":{result}}}"#);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for response_body in [
                r#"{"success":true,"result":{"access_token":"t","expire_time":3600}}"#.to_owned(),
                body,
            ] {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut request = vec![0; 8192];
                let _ = stream.read(&mut request).await;
                let response = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{response_body}", response_body.len());
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        let error = local_test(format!("http://{address}"))
            .send_commands(
                "dev-1",
                &[TuyaCloudCommand {
                    code: "switch_1".into(),
                    value: Value::Bool(true),
                }],
            )
            .await
            .unwrap_err();
        assert_eq!(error.code(), "TUYA_CLOUD_COMMAND_REJECTED");
        assert!(!error.write_may_be_sent());
    }
}
