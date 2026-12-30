//! Strict discovery response parsing split from UDP listener coordination.
use super::{udp_discovery_key, Ipv4Cidr, MAX_DISCOVERY_PACKET};
use crate::tuya::{decode_frame, TuyaProtocolVersion};
use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

/// Validate and parse a discovery response. The peer port is never trusted as
/// identity; the reported address must match the actual peer and a private
/// authorized CIDR.
pub fn parse_discovery_packet(
    bytes: &[u8],
    peer: SocketAddr,
    subnets: &[Ipv4Cidr],
    allow_loopback_test: bool,
) -> Option<(String, Value)> {
    if bytes.is_empty() || bytes.len() > MAX_DISCOVERY_PACKET {
        return None;
    }
    let peer_v4 = match peer.ip() {
        IpAddr::V4(ip) => ip,
        IpAddr::V6(_) => return None,
    };
    let loopback_peer = allow_loopback_test && peer.ip().is_loopback();
    if !loopback_peer
        && (!peer_v4.is_private() || !subnets.iter().any(|subnet| subnet.contains(peer_v4)))
    {
        return None;
    }
    let decoded: Vec<u8>;
    let payload = if bytes.starts_with(&[0, 0, 0x55, 0xaa]) {
        if bytes.len() < 28 {
            return None;
        }
        let declared = u32::from_be_bytes(bytes.get(12..16)?.try_into().ok()?) as usize;
        if declared < 12 || 16usize.checked_add(declared)? != bytes.len() {
            return None;
        }
        if u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?) != 0 {
            return None;
        }
        if bytes.get(bytes.len() - 4..)? != [0, 0, 0xaa, 0x55] {
            return None;
        }
        let expected_crc = u32::from_be_bytes(
            bytes
                .get(bytes.len() - 8..bytes.len() - 4)?
                .try_into()
                .ok()?,
        );
        if crc32fast::hash(&bytes[..bytes.len() - 8]) != expected_crc {
            return None;
        }
        let key = udp_discovery_key();
        let mut encrypted = bytes[20..bytes.len() - 8].to_vec();
        if !encrypted.len().is_multiple_of(16) {
            return None;
        }
        decoded = crate::tuya::aes128_ecb_decrypt_padded(&key, &encrypted).ok()?;
        encrypted.clear();
        trim_zero_tail(&decoded)
    } else if bytes.starts_with(&[0, 0, 0x66, 0x99]) {
        let key = udp_discovery_key();
        let mut frame = decode_frame(TuyaProtocolVersion::V35, bytes, &key, false).ok()?;
        let payload = if serde_json::from_slice::<Value>(trim_zero_tail(&frame.payload)).is_ok() {
            std::mem::take(&mut frame.payload)
        } else {
            let with_retcode = decode_frame(TuyaProtocolVersion::V35, bytes, &key, true).ok()?;
            if with_retcode.retcode != Some(0) {
                return None;
            }
            with_retcode.payload
        };
        decoded = payload;
        trim_zero_tail(&decoded)
    } else {
        bytes
    };
    let trimmed = trim_ascii_tail(payload);
    if !trimmed.starts_with(b"{") {
        let key = udp_discovery_key();
        let decrypted = crate::tuya::aes128_ecb_decrypt_padded(&key, trimmed).ok()?;
        let clean = trim_zero_tail(&decrypted).to_vec();
        return parse_json_fields(&clean, peer_v4, loopback_peer, subnets);
    }
    parse_json_fields(trimmed, peer_v4, loopback_peer, subnets)
}

fn trim_zero_tail(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1] == 0 {
        end -= 1;
    }
    &bytes[..end]
}

fn trim_ascii_tail(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[start..end]
}

fn parse_json_fields(
    bytes: &[u8],
    peer_v4: Ipv4Addr,
    loopback_peer: bool,
    subnets: &[Ipv4Cidr],
) -> Option<(String, Value)> {
    if bytes.is_empty() || bytes.len() > MAX_DISCOVERY_PACKET {
        return None;
    }
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let object = value.as_object()?;
    if object.len() > 64 {
        return None;
    }
    let id = value
        .get("gwId")
        .or_else(|| value.get("devId"))
        .or_else(|| value.get("id"))
        .and_then(Value::as_str)?;
    if !(4..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return None;
    }
    let reported_ip: Ipv4Addr = value.get("ip")?.as_str()?.parse().ok()?;
    if reported_ip != peer_v4 {
        return None;
    }
    if !loopback_peer
        && (!reported_ip.is_private() || !subnets.iter().any(|subnet| subnet.contains(reported_ip)))
    {
        return None;
    }
    let version = value
        .get("version")
        .and_then(Value::as_str)
        .filter(|text| text.len() <= 16 && !text.chars().any(char::is_control))
        .unwrap_or("")
        .to_owned();
    let product_key = value
        .get("productKey")
        .and_then(Value::as_str)
        .filter(|text| text.len() <= 64 && !text.chars().any(char::is_control))
        .unwrap_or("")
        .to_owned();
    Some((
        id.to_owned(),
        json!({
            "id": id,
            "ip": peer_v4.to_string(),
            "version": version,
            "productKey": product_key,
        }),
    ))
}

pub fn parse_discovery_response(
    bytes: &[u8],
    peer: SocketAddr,
    subnet: &str,
    allow_loopback_test: bool,
) -> Option<(String, Value)> {
    let subnet = Ipv4Cidr::parse(subnet)?;
    parse_discovery_packet(bytes, peer, &[subnet], allow_loopback_test)
}
