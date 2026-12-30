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
