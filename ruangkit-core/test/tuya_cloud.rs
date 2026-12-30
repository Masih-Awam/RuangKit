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
    assert_eq!(devices[0].status[0].code, "switch");
    let cached = client.access_token().await.unwrap();
    assert_eq!(cached.as_str(), "secret-token");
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
        (200, r#"{"success":true,"result":{}}"#),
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
