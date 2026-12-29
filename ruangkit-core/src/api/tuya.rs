use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

pub(crate) async fn discover(Json(body): Json<Value>) -> Response {
    let subnet = body
        .get("subnet")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| std::env::var("TUYA_LAN_SUBNET").ok())
        .unwrap_or_else(|| "192.168.1.0/24".to_owned());
    match discover_devices(&subnet).await {
        Ok(devices) => Json(json!({"ok":true,"devices":devices})).into_response(),
        Err(error) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":error})),
        )
            .into_response(),
    }
}

pub(crate) async fn discover_devices(subnet: &str) -> Result<Vec<Value>, &'static str> {
    let target = discovery_broadcast(subnet)?;
    let mut merged = std::collections::BTreeMap::new();
    let mut successes = 0;
    for port in [6666, 6667] {
        if let Ok(devices) = discover_on_udp(target, port, subnet).await {
            successes += 1;
            for device in devices {
                if let (Some(id), Some(ip)) = (
                    device.get("id").and_then(Value::as_str),
                    device.get("ip").and_then(Value::as_str),
                ) {
                    if !discovery_ip_in_subnet(subnet, ip) {
                        continue;
                    }
                    if merged.len() >= 256 && !merged.contains_key(id) {
                        break;
                    }
                    merged.insert(id.to_owned(), device);
                }
            }
        }
    }
    if successes == 0 {
        return Err("Tuya LAN discovery failed");
    }
    Ok(merged.into_values().collect())
}

fn discovery_ip_in_subnet(cidr: &str, raw_ip: &str) -> bool {
    let Ok(ip) = raw_ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let Some((raw_network, raw_prefix)) = cidr.split_once('/') else {
        return false;
    };
    let (Ok(network), Ok(prefix)) = (
        raw_network.parse::<std::net::Ipv4Addr>(),
        raw_prefix.parse::<u32>(),
    ) else {
        return false;
    };
    if !network.is_private() || !ip.is_private() || !(24..=32).contains(&prefix) {
        return false;
    }
    let mask = if prefix == 32 {
        u32::MAX
    } else {
        u32::MAX << (32 - prefix)
    };
    u32::from(network) & mask == u32::from(ip) & mask
}

fn discovery_broadcast(cidr: &str) -> Result<std::net::SocketAddr, &'static str> {
    use std::net::{Ipv4Addr, SocketAddr};
    let (address, prefix) = cidr
        .split_once('/')
        .ok_or("A private IPv4 subnet (CIDR) is required")?;
    let ip: Ipv4Addr = address.parse().map_err(|_| "Invalid IPv4 subnet")?;
    let prefix: u32 = prefix.parse().map_err(|_| "Invalid subnet prefix")?;
    let private = ip.is_private();
    if !private || !(24..=32).contains(&prefix) {
        return Err("Discovery is restricted to private IPv4 subnets of /24 or smaller");
    }
    let mask = if prefix == 32 {
        u32::MAX
    } else {
        u32::MAX << (32 - prefix)
    };
    let network = u32::from(ip) & mask;
    let broadcast = network | !mask;
    Ok(SocketAddr::from((Ipv4Addr::from(broadcast), 6667)))
}

async fn discover_on_udp(
    target: std::net::SocketAddr,
    port: u16,
    subnet: &str,
) -> std::io::Result<Vec<Value>> {
    discover_on_udp_inner(target, port, port, subnet, false).await
}

async fn discover_on_udp_inner(
    target: std::net::SocketAddr,
    port: u16,
    source_port: u16,
    subnet: &str,
    allow_loopback_test: bool,
) -> std::io::Result<Vec<Value>> {
    use tokio::net::UdpSocket;
    let socket = UdpSocket::bind(("0.0.0.0", source_port)).await?;
    socket.set_broadcast(true)?;
    let target = std::net::SocketAddr::new(target.ip(), port);
    let probe = br#"{"from":"app","ip":"0.0.0.0","uuid":"ruangkit-core","mtime":0,"encrypt":false,"productKey":""}"#;
    socket.send_to(probe, target).await?;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut devices = std::collections::BTreeMap::new();
    let mut buffer = [0u8; 4096];
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline || devices.len() >= 256 {
            break;
        }
        let Ok(Ok((size, peer))) =
            tokio::time::timeout(deadline - now, socket.recv_from(&mut buffer)).await
        else {
            break;
        };
        if size == 0 || size > buffer.len() {
            continue;
        }
        if !(allow_loopback_test && peer.ip().is_loopback())
            && !valid_discovery_source_port(peer.port(), port)
        {
            continue;
        }
        if let Some((id, device)) =
            parse_discovery_response(&buffer[..size], peer, subnet, allow_loopback_test)
        {
            devices.insert(id, device);
        }
    }
    Ok(devices.into_values().collect())
}

fn valid_discovery_source_port(actual: u16, expected: u16) -> bool {
    matches!(expected, 6666 | 6667) && actual == expected
}

fn parse_discovery_response(
    bytes: &[u8],
    peer: std::net::SocketAddr,
    subnet: &str,
    allow_loopback_test: bool,
) -> Option<(String, Value)> {
    if !(allow_loopback_test && peer.ip().is_loopback()) {
        crate::tuya_local::validate_target(&peer.ip().to_string()).ok()?;
        if !discovery_ip_in_subnet(subnet, &peer.ip().to_string()) {
            return None;
        }
    }
    let owned_payload: Vec<u8>;
    let payload = if bytes.starts_with(&[0, 0, 0x55, 0xaa]) {
        if bytes.len() < 28 {
            return None;
        }
        let declared = u32::from_be_bytes(bytes.get(12..16)?.try_into().ok()?) as usize;
        if declared < 12 || 16usize.checked_add(declared)? != bytes.len() {
            return None;
        }
        let retcode = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
        if retcode != 0 {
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
        &bytes[20..bytes.len() - 8]
    } else if bytes.starts_with(&[0, 0, 0x66, 0x99]) {
        use md5::Digest;
        let udp_key: [u8; 16] = md5::Md5::digest(b"yGAdlopoPVldABfn").into();
        let frame = crate::tuya::decode_frame(
            crate::tuya::TuyaProtocolVersion::V35,
            bytes,
            &udp_key,
            false,
        )
        .ok()?;
        let mut plaintext = frame.payload;
        while plaintext.last() == Some(&0) {
            plaintext.pop();
        }
        let plaintext = if serde_json::from_slice::<Value>(&plaintext).is_ok() {
            plaintext
        } else {
            let with_retcode = crate::tuya::decode_frame(
                crate::tuya::TuyaProtocolVersion::V35,
                bytes,
                &udp_key,
                true,
            )
            .ok()?;
            if with_retcode.retcode != Some(0) {
                return None;
            }
            let mut payload = with_retcode.payload;
            while payload.last() == Some(&0) {
                payload.pop();
            }
            payload
        };
        owned_payload = plaintext;
        &owned_payload
    } else {
        bytes
    };
    let plaintext = if std::str::from_utf8(payload)
        .ok()
        .is_some_and(|text| text.trim_start().starts_with('{'))
    {
        payload.to_vec()
    } else {
        use md5::Digest;
        let key: [u8; 16] = md5::Md5::digest(b"yGAdlopoPVldABfn").into();
        crate::tuya::aes128_ecb_decrypt_padded(&key, payload).ok()?
    };
    let start = plaintext.iter().position(|byte| *byte == b'{')?;
    let end = plaintext.iter().rposition(|byte| *byte == b'}')?;
    if end <= start {
        return None;
    }
    let value: Value = serde_json::from_slice(&plaintext[start..=end]).ok()?;
    let id = value
        .get("gwId")
        .or_else(|| value.get("devId"))
        .or_else(|| value.get("id"))
        .and_then(Value::as_str)?;
    if id.is_empty() || id.len() > 128 {
        return None;
    }
    if !valid_tuya_device_id(id) {
        return None;
    }
    let reported_ip: std::net::IpAddr = value.get("ip")?.as_str()?.parse().ok()?;
    if reported_ip != peer.ip()
        || (!(allow_loopback_test && reported_ip.is_loopback())
            && (crate::tuya_local::validate_target(&reported_ip.to_string()).is_err()
                || !discovery_ip_in_subnet(subnet, &reported_ip.to_string())))
    {
        return None;
    }
    Some((
        id.to_owned(),
        json!({"id":id,"ip":peer.ip().to_string(),"version":value.get("version").and_then(Value::as_str).unwrap_or("")}),
    ))
}

pub(crate) fn valid_tuya_device_id(value: &str) -> bool {
    (4..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[cfg(test)]
#[path = "../../test/api/tuya.rs"]
mod tests;
