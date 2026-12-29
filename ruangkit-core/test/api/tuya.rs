#[test]
fn tuya_discovery_is_private_bounded_and_filters_untrusted_responses() {
    assert_eq!(
        super::discovery_broadcast("192.168.10.12/24")
            .unwrap()
            .to_string(),
        "192.168.10.255:6667"
    );
    assert!(super::discovery_broadcast("8.8.8.0/24").is_err());
    assert!(super::discovery_broadcast("192.168.10.0/16").is_err());
    let response = br#"{"gwId":"device-1","ip":"192.168.10.4","version":"3.5"}"#;
    let peer: std::net::SocketAddr = "192.168.10.4:6667".parse().unwrap();
    assert!(super::parse_discovery_response(response, peer, "192.168.10.0/24", false).is_some());
    assert!(super::parse_discovery_response(
        response,
        "192.168.11.4:6667".parse().unwrap(),
        "192.168.10.0/24",
        false
    )
    .is_none());
    assert!(super::parse_discovery_response(b"not-json", peer, "192.168.10.0/24", false).is_none());
    assert!(super::parse_discovery_response(
        response,
        "192.168.10.4:6000".parse().unwrap(),
        "192.168.10.0/24",
        false
    )
    .is_some());

    use md5::Digest;
    let key: [u8; 16] = md5::Md5::digest(b"yGAdlopoPVldABfn").into();
    let encrypted = crate::tuya::aes128_ecb_encrypt_padded(
        &key,
        br#"{"gwId":"framed-device","ip":"192.168.10.4","version":"3.3"}"#,
    )
    .unwrap();
    let mut framed = vec![0; 16];
    framed[2..4].copy_from_slice(&0x55aau16.to_be_bytes());
    framed[12..16].copy_from_slice(&((encrypted.len() + 12) as u32).to_be_bytes());
    framed.extend_from_slice(&0u32.to_be_bytes());
    framed.extend_from_slice(&encrypted);
    let crc = crc32fast::hash(&framed);
    framed.extend_from_slice(&crc.to_be_bytes());
    framed.extend_from_slice(&[0, 0, 0xaa, 0x55]);
    assert!(super::parse_discovery_response(&framed, peer, "192.168.10.0/24", false).is_some());
    let mut corrupted = framed.clone();
    corrupted[25] ^= 0x80;
    assert!(super::parse_discovery_response(&corrupted, peer, "192.168.10.0/24", false).is_none());
    let mut bad_length = framed;
    bad_length[15] ^= 1;
    assert!(super::parse_discovery_response(&bad_length, peer, "192.168.10.0/24", false).is_none());
    assert!(super::parse_discovery_response(
        &[0, 0, 0x66, 0x99, 0, 0, 0, 0],
        peer,
        "192.168.10.0/24",
        false
    )
    .is_none());
    let udp_key: [u8; 16] = md5::Md5::digest(b"yGAdlopoPVldABfn").into();
    let v35 = crate::tuya::encode_frame(
        crate::tuya::TuyaProtocolVersion::V35,
        11,
        0x08,
        br#"{"gwId":"device-6699","ip":"192.168.10.4","version":"3.5"}"#,
        &udp_key,
        Some(0),
    )
    .unwrap();
    assert!(super::parse_discovery_response(&v35, peer, "192.168.10.0/24", false).is_some());
    let mut padded_plaintext =
        br#"{"gwId":"device-pad","ip":"192.168.10.4","version":"3.5"}"#.to_vec();
    padded_plaintext.extend_from_slice(&[0, 0]);
    let padded_no_retcode = crate::tuya::encode_frame(
        crate::tuya::TuyaProtocolVersion::V35,
        12,
        0x08,
        &padded_plaintext,
        &udp_key,
        None,
    )
    .unwrap();
    assert!(
        super::parse_discovery_response(&padded_no_retcode, peer, "192.168.10.0/24", false,)
            .is_some()
    );
    let mut bad_v35 = v35;
    bad_v35[20] ^= 1;
    assert!(super::parse_discovery_response(&bad_v35, peer, "192.168.10.0/24", false).is_none());
    assert!(super::discovery_ip_in_subnet(
        "192.168.10.0/24",
        "192.168.10.44"
    ));
    assert!(!super::discovery_ip_in_subnet(
        "192.168.10.0/24",
        "192.168.11.44"
    ));
    assert!(super::valid_tuya_device_id("device-01"));
    assert!(!super::valid_tuya_device_id("../bad"));
    assert!(!super::valid_tuya_device_id("a"));
}

#[test]
fn tuya_discovery_source_port_policy_accepts_only_expected_vendor_ports() {
    assert!(super::valid_discovery_source_port(6666, 6666));
    assert!(super::valid_discovery_source_port(6667, 6667));
    assert!(!super::valid_discovery_source_port(6667, 6666));
    assert!(!super::valid_discovery_source_port(6666, 6667));
    assert!(!super::valid_discovery_source_port(45678, 6667));
    assert!(!super::valid_discovery_source_port(6667, 1234));
}

#[tokio::test]
async fn mock_udp_tuya_discovery_stays_on_requested_local_target() {
    use tokio::net::UdpSocket;
    let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = server.local_addr().unwrap();
    let responder = tokio::spawn(async move {
        let mut probe = [0u8; 256];
        let (_, peer) = server.recv_from(&mut probe).await.unwrap();
        server
            .send_to(
                br#"{"gwId":"device-mock","ip":"127.0.0.1","version":"3.3"}"#,
                peer,
            )
            .await
            .unwrap();
    });
    let devices = super::discover_on_udp_inner(addr, addr.port(), 0, "127.0.0.0/8", true)
        .await
        .unwrap();
    responder.await.unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["id"], "device-mock");
    assert_eq!(devices[0]["ip"], "127.0.0.1");
}
