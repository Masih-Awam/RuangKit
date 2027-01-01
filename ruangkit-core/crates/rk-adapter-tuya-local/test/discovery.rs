use super::*;

#[test]
fn discovery_formats_and_ephemeral_ports_parse_with_strict_validation() {
    let subnet = Ipv4Cidr::parse("192.168.10.0/24").unwrap();
    let peer: SocketAddr = "192.168.10.4:45678".parse().unwrap();
    let plain = br#"{"gwId":"device-1","ip":"192.168.10.4","version":"3.5"}"#;
    assert!(parse_discovery_packet(plain, peer, &[subnet], false).is_some());
    assert!(parse_discovery_packet(
        br#"{"gwId":"device-1","ip":"192.168.10.5","version":"3.5"}"#,
        peer,
        &[subnet],
        false
    )
    .is_none());
    assert!(parse_discovery_packet(b"not-json", peer, &[subnet], false).is_none());
    let key = udp_discovery_key();
    let encrypted = crate::tuya::aes128_ecb_encrypt_padded(&key, plain).unwrap();
    let mut framed = vec![0; 16];
    framed[2..4].copy_from_slice(&0x55aau16.to_be_bytes());
    framed[12..16].copy_from_slice(&((encrypted.len() + 12) as u32).to_be_bytes());
    framed.extend_from_slice(&0u32.to_be_bytes());
    framed.extend_from_slice(&encrypted);
    let crc = crc32fast::hash(&framed);
    framed.extend_from_slice(&crc.to_be_bytes());
    framed.extend_from_slice(&[0, 0, 0xaa, 0x55]);
    assert!(parse_discovery_packet(&framed, peer, &[subnet], false).is_some());
    let mut corrupted = framed.clone();
    corrupted[25] ^= 0x80;
    assert!(parse_discovery_packet(&corrupted, peer, &[subnet], false).is_none());
}

#[test]
fn private_subnet_selection_uses_injected_interfaces_and_rejects_public() {
    let interfaces = vec![
        ("eth0".to_string(), "192.168.44.10".parse().unwrap()),
        ("vpn0".to_string(), "10.8.0.4".parse().unwrap()),
        ("pub0".to_string(), "8.8.8.8".parse().unwrap()),
    ];
    let selected = select_private_subnets(None, None, Some(&interfaces)).unwrap();
    assert_eq!(selected.len(), 2);
    let one = select_private_subnets(None, Some("vpn0"), Some(&interfaces)).unwrap();
    assert_eq!(one.len(), 1);
    assert_eq!(one[0].to_string(), "10.8.0.0/24");
    assert!(select_private_subnets(Some("8.8.8.0/24"), None, None).is_err());
    assert!(discovery_broadcast("192.168.10.12/24").is_ok());
    assert!(discovery_broadcast("192.168.10.0/16").is_err());
}

async fn allocate_udp_ports(count: usize) -> Vec<u16> {
    let mut sockets = Vec::new();
    let mut ports = Vec::new();
    for _ in 0..count {
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        ports.push(socket.local_addr().unwrap().port());
        sockets.push(socket);
    }
    drop(sockets);
    ports
}

#[tokio::test]
async fn discover_binds_explicit_ports_reports_bind_failures_and_finds_loopback_candidate() {
    let responder = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let responder_addr = responder.local_addr().unwrap();
    let ports = allocate_udp_ports(3).await;
    let test_ports = [ports[0], ports[1], ports[2]];
    let reply_task = tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        for _ in 0..3 {
            let Ok(Ok((_, peer))) =
                tokio::time::timeout(Duration::from_secs(1), responder.recv_from(&mut buf)).await
            else {
                break;
            };
            let body = br#"{"gwId":"udp-device-1","ip":"127.0.0.1","version":"3.5"}"#;
            let _ = responder.send_to(body, peer).await;
        }
    });
    let options = DiscoveryOptions {
        subnet: None,
        interface: None,
        timeout: Duration::from_millis(350),
        fast: false,
        force_scan: false,
        scan_subnet: None,
        max_scan_hosts: 4,
        scan_concurrency: 2,
        allow_loopback_test: true,
        skip_tcp_ips: Vec::new(),
        test_bind_ports: Some(test_ports),
        test_target: Some(responder_addr),
        test_interfaces: Some(vec![("eth0".into(), "10.0.0.2".parse().unwrap())]),
        test_interface_cidrs: None,
    };
    let outcome = discover(options).await.unwrap();
    assert!(outcome.port_diagnostics.iter().all(|diag| diag.bound));
    assert!(outcome
        .port_diagnostics
        .iter()
        .any(|diag| diag.port == 7000));
    assert!(outcome
        .candidates
        .iter()
        .any(|candidate| candidate.id == "udp-device-1" && candidate.ip == "127.0.0.1"));
    let _ = reply_task.await;

    // Occupied port is reported as failed while remaining ports still work.
    let occupied = tokio::net::UdpSocket::bind(format!("127.0.0.1:{}", ports[0]))
        .await
        .unwrap();
    let responder2 = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let responder2_addr = responder2.local_addr().unwrap();
    let reply2 = tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        for _ in 0..2 {
            let Ok(Ok((_, peer))) =
                tokio::time::timeout(Duration::from_secs(1), responder2.recv_from(&mut buf)).await
            else {
                break;
            };
            let _ = responder2
                .send_to(
                    br#"{"gwId":"udp-device-2","ip":"127.0.0.1","version":"3.5"}"#,
                    peer,
                )
                .await;
        }
    });
    let outcome = discover(DiscoveryOptions {
        timeout: Duration::from_millis(600),
        allow_loopback_test: true,
        test_bind_ports: Some(test_ports),
        test_target: Some(responder2_addr),
        test_interfaces: Some(vec![("eth0".into(), "10.0.0.2".parse().unwrap())]),
        ..DiscoveryOptions::default()
    })
    .await
    .unwrap();
    let failed = outcome
        .port_diagnostics
        .iter()
        .find(|diag| diag.port == 6666)
        .unwrap();
    assert!(!failed.bound);
    assert_eq!(failed.error_code, Some("TUYA_DISCOVERY_BIND_FAILED"));
    assert_eq!(
        outcome
            .port_diagnostics
            .iter()
            .filter(|diag| diag.bound)
            .count(),
        2
    );
    assert!(outcome
        .candidates
        .iter()
        .any(|candidate| candidate.id == "udp-device-2"));
    drop(occupied);
    let _ = reply2.await;
}

#[tokio::test]
async fn force_scan_uses_bounded_explicit_subnet_and_explicit_tcp_probe() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:6668")
        .await
        .unwrap();
    let _accept = tokio::spawn(async move {
        let _ = listener.accept().await;
    });
    let sink = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let sink_addr = sink.local_addr().unwrap();
    let ports = allocate_udp_ports(3).await;
    let outcome = discover(DiscoveryOptions {
        subnet: None,
        interface: None,
        timeout: Duration::from_millis(500),
        fast: false,
        force_scan: true,
        scan_subnet: Some("127.0.0.1/32".into()),
        max_scan_hosts: 2,
        scan_concurrency: 2,
        allow_loopback_test: true,
        skip_tcp_ips: Vec::new(),
        test_bind_ports: Some([ports[0], ports[1], ports[2]]),
        test_target: Some(sink_addr),
        test_interfaces: Some(vec![("eth0".into(), "10.0.0.2".parse().unwrap())]),
        test_interface_cidrs: None,
    })
    .await
    .unwrap();
    assert!(outcome.candidates.iter().any(|candidate| {
        candidate.source == "force_scan"
            && candidate.ip == "127.0.0.1"
            && candidate.tcp_open
            && !candidate.verified
    }));
}

#[test]
fn ethernet_wifi_multi_interface_cidrs_and_loopback_exclusion() {
    let cidrs = vec![
        (
            "Loopback".to_string(),
            "127.0.0.1".parse().unwrap(),
            "255.0.0.0".parse().unwrap(),
        ),
        (
            "Ethernet".to_string(),
            "192.168.10.42".parse().unwrap(),
            "255.255.255.0".parse().unwrap(),
        ),
        (
            "Wi-Fi".to_string(),
            "10.10.1.19".parse().unwrap(),
            "255.255.255.0".parse().unwrap(),
        ),
        (
            "LinkLocal".to_string(),
            "169.254.12.3".parse().unwrap(),
            "255.255.0.0".parse().unwrap(),
        ),
    ];
    let selected = select_private_subnets_with_cidrs(None, None, Some(&cidrs)).unwrap();
    let names: Vec<String> = selected.iter().map(ToString::to_string).collect();
    assert_eq!(names, vec!["10.10.1.0/24", "192.168.10.0/24"]);

    let explicit =
        select_private_subnets_with_cidrs(Some("10.10.1.0/24"), None, Some(&cidrs)).unwrap();
    assert_eq!(
        explicit.iter().map(ToString::to_string).collect::<Vec<_>>(),
        vec!["10.10.1.0/24"]
    );
}

#[tokio::test]
async fn v35_6699_packet_fixture_and_zero_result_completion_subnets() {
    let subnet = Ipv4Cidr::parse("10.10.1.0/24").unwrap();
    let peer: SocketAddr = "10.10.1.55:7000".parse().unwrap();
    let key = udp_discovery_key();
    let payload = br#"{"gwId":"v35-wifi-dev","ip":"10.10.1.55","version":"3.5","productKey":"pk1"}"#;
    let framed = crate::tuya::encode_frame(TuyaProtocolVersion::V35, 1, 0x00, payload, &key, None)
        .unwrap();
    let (id, parsed) = parse_discovery_packet(&framed, peer, &[subnet], false).unwrap();
    assert_eq!(id, "v35-wifi-dev");
    assert_eq!(parsed["version"], "3.5");
    assert_eq!(parsed["ip"], "10.10.1.55");

    let ports = allocate_udp_ports(3).await;
    let sink = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let outcome = discover(DiscoveryOptions {
        timeout: Duration::from_millis(120),
        allow_loopback_test: true,
        test_bind_ports: Some([ports[0], ports[1], ports[2]]),
        test_target: Some(sink.local_addr().unwrap()),
        test_interface_cidrs: Some(vec![
            (
                "Ethernet".into(),
                "192.168.10.42".parse().unwrap(),
                "255.255.255.0".parse().unwrap(),
            ),
            (
                "Wi-Fi".into(),
                "10.10.1.19".parse().unwrap(),
                "255.255.255.0".parse().unwrap(),
            ),
        ]),
        ..DiscoveryOptions::default()
    })
    .await
    .unwrap();
    assert!(outcome.candidates.is_empty());
    assert_eq!(outcome.subnets, vec!["10.10.1.0/24", "192.168.10.0/24"]);
    assert_eq!(outcome.port_diagnostics.len(), 3);
}
