//! Bounded Tuya LAN discovery for UDP 6666/6667/7000 with reusable packet
//! validation. Discovery results are unverified candidates, never enrolled
//! devices or proof of identity.

use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use crate::tuya::{encode_frame, TuyaProtocolVersion};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::Duration;
use tokio::net::UdpSocket;

#[path = "discovery_parse.rs"]
mod discovery_parse;

pub const DISCOVERY_PORTS: [u16; 3] = [6666, 6667, 7000];
pub const DEVICE_PORT: u16 = 6668;
pub const MAX_DISCOVERY_PACKET: usize = 8192;
const UDP_DISCOVERY_KEY: &[u8; 16] = b"yGAdlopoPVldABfn";

#[derive(Clone, Debug)]
pub struct DiscoveryOptions {
    pub subnet: Option<String>,
    pub interface: Option<String>,
    pub timeout: Duration,
    pub fast: bool,
    pub force_scan: bool,
    pub scan_subnet: Option<String>,
    pub max_scan_hosts: usize,
    pub scan_concurrency: usize,
    pub allow_loopback_test: bool,
    #[doc(hidden)]
    pub skip_tcp_ips: Vec<Ipv4Addr>,
    #[doc(hidden)]
    pub test_bind_ports: Option<[u16; 3]>,
    #[doc(hidden)]
    pub test_target: Option<SocketAddr>,
    #[doc(hidden)]
    pub test_interfaces: Option<Vec<(String, Ipv4Addr)>>,
}

impl Default for DiscoveryOptions {
    fn default() -> Self {
        Self {
            subnet: None,
            interface: None,
            timeout: Duration::from_secs(10),
            fast: false,
            force_scan: false,
            scan_subnet: None,
            max_scan_hosts: 64,
            scan_concurrency: 8,
            allow_loopback_test: false,
            skip_tcp_ips: Vec::new(),
            test_bind_ports: None,
            test_target: None,
            test_interfaces: None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct PortDiagnostic {
    pub port: u16,
    pub bound: bool,
    pub error_code: Option<&'static str>,
}

#[derive(Clone, Debug)]
pub struct DiscoveryCandidate {
    pub id: String,
    pub ip: String,
    pub version: String,
    pub source: String,
    pub port: u16,
    pub product_key: String,
    pub verified: bool,
    pub identity_confidence: String,
    pub conflict: bool,
    pub tcp_open: bool,
}

impl DiscoveryCandidate {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "ip": self.ip,
            "version": self.version,
            "source": self.source,
            "port": self.port,
            "productKey": self.product_key,
            "verified": self.verified,
            "identityConfidence": self.identity_confidence,
            "conflict": self.conflict,
            "tcpOpen": self.tcp_open,
            "status": "candidate",
        })
    }
}

#[derive(Clone, Debug, Default)]
pub struct DiscoveryOutcome {
    pub candidates: Vec<DiscoveryCandidate>,
    pub port_diagnostics: Vec<PortDiagnostic>,
    pub partial_errors: Vec<String>,
    pub subnets: Vec<String>,
}

impl DiscoveryOutcome {
    pub fn to_json(&self) -> Value {
        json!({
            "candidates": self.candidates.iter().map(DiscoveryCandidate::to_json).collect::<Vec<_>>(),
            "portDiagnostics": self.port_diagnostics.iter().map(|p| json!({
                "port": p.port,
                "bound": p.bound,
                "errorCode": p.error_code,
            })).collect::<Vec<_>>(),
            "partialErrors": self.partial_errors,
            "subnets": self.subnets,
            "verified": false,
        })
    }
}

pub fn valid_discovery_source_port(_actual: u16) -> bool {
    true
}

const UDP_PROBE: &[u8] =
    br#"{"from":"app","ip":"0.0.0.0","uuid":"ruangkit-core","mtime":0,"encrypt":false,"productKey":""}"#;

pub(crate) fn udp_discovery_key() -> [u8; 16] {
    use md5::Digest;
    md5::Md5::digest(UDP_DISCOVERY_KEY).into()
}

fn port_probe(port: u16) -> Result<Vec<u8>, TuyaLocalError> {
    if port == 7000 {
        let key = udp_discovery_key();
        encode_frame(TuyaProtocolVersion::V35, 0, 0x00, UDP_PROBE, &key, None).map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::ProtocolError,
                "discovery_probe",
                error.to_string(),
            )
        })
    } else {
        Ok(UDP_PROBE.to_vec())
    }
}

pub fn discovery_ip_in_subnet(cidr: &str, raw_ip: &str) -> bool {
    let Ok(ip) = raw_ip.parse::<Ipv4Addr>() else {
        return false;
    };
    let Some(network) = Ipv4Cidr::parse(cidr) else {
        return false;
    };
    network.contains(ip)
}

#[derive(Clone, Copy, Debug)]
pub struct Ipv4Cidr {
    network: u32,
    prefix: u8,
}

impl Ipv4Cidr {
    pub fn parse(value: &str) -> Option<Self> {
        let (address, prefix) = value.split_once('/')?;
        let ip: Ipv4Addr = address.parse().ok()?;
        let prefix: u8 = prefix.parse().ok()?;
        if !ip.is_private() || !(24..=32).contains(&prefix) {
            return None;
        }
        let mask = if prefix == 32 {
            u32::MAX
        } else {
            u32::MAX << (32 - prefix)
        };
        Some(Self {
            network: u32::from(ip) & mask,
            prefix,
        })
    }

    pub fn from_loopback_test(ip: Ipv4Addr) -> Self {
        Self {
            network: u32::from(ip),
            prefix: 32,
        }
    }

    pub fn from_interface(ip: Ipv4Addr) -> Option<Self> {
        if !ip.is_private() && !ip.is_loopback() {
            return None;
        }
        Self::parse(&format!("{ip}/24"))
    }

    pub fn broadcast(self) -> Ipv4Addr {
        let mask = if self.prefix == 32 {
            u32::MAX
        } else {
            u32::MAX << (32 - self.prefix)
        };
        Ipv4Addr::from(self.network | !mask)
    }

    pub fn contains(self, ip: Ipv4Addr) -> bool {
        if !ip.is_private() {
            return false;
        }
        let mask = if self.prefix == 32 {
            u32::MAX
        } else {
            u32::MAX << (32 - self.prefix)
        };
        (u32::from(ip) & mask) == self.network
    }

    pub fn addresses(self) -> impl Iterator<Item = Ipv4Addr> {
        let mask = if self.prefix == 32 {
            u32::MAX
        } else {
            u32::MAX << (32 - self.prefix)
        };
        let (first, last) = if self.prefix == 32 {
            (self.network, self.network)
        } else {
            (
                self.network.saturating_add(1),
                (self.network | !mask).saturating_sub(1),
            )
        };
        (first..=last).map(Ipv4Addr::from)
    }
}

impl std::fmt::Display for Ipv4Cidr {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "{}/{}",
            Ipv4Addr::from(self.network),
            self.prefix
        )
    }
}

pub fn discovery_broadcast(cidr: &str) -> Result<SocketAddr, &'static str> {
    let parsed = Ipv4Cidr::parse(cidr)
        .ok_or("Discovery is restricted to private IPv4 subnets of /24 or smaller")?;
    Ok(SocketAddr::from((parsed.broadcast(), 6667)))
}

#[cfg(unix)]
fn enumerate_unix_interfaces() -> Vec<(String, Ipv4Addr)> {
    let mut output = Vec::new();
    unsafe {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut head) != 0 {
            return output;
        }
        let mut current = head;
        while !current.is_null() {
            let entry = &*current;
            if !entry.ifa_addr.is_null() && (*entry.ifa_addr).sa_family as i32 == libc::AF_INET {
                let address = &*(entry.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(address.sin_addr.s_addr));
                if let Ok(name) = std::ffi::CStr::from_ptr(entry.ifa_name).to_str() {
                    output.push((name.to_owned(), ip));
                }
            }
            current = entry.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    output
}

#[cfg(not(unix))]
fn enumerate_unix_interfaces() -> Vec<(String, Ipv4Addr)> {
    Vec::new()
}

fn route_local_ip() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip),
        _ => None,
    }
}

pub fn select_private_subnets(
    explicit_subnet: Option<&str>,
    interface: Option<&str>,
    injected: Option<&[(String, Ipv4Addr)]>,
) -> Result<Vec<Ipv4Cidr>, TuyaLocalError> {
    if let Some(subnet) = explicit_subnet.filter(|value| !value.trim().is_empty()) {
        let parsed = Ipv4Cidr::parse(subnet.trim()).ok_or_else(|| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "discovery_subnet",
                "discovery subnet must be a private IPv4 CIDR /24-/32",
            )
        })?;
        return Ok(vec![parsed]);
    }
    let enumerated = injected
        .map(|items| items.to_vec())
        .unwrap_or_else(enumerate_unix_interfaces);
    let mut subnets = BTreeMap::<String, Ipv4Cidr>::new();
    for (name, ip) in enumerated {
        if interface.is_some_and(|wanted| wanted != name) {
            continue;
        }
        if ip.is_private() {
            if let Some(cidr) = Ipv4Cidr::from_interface(ip) {
                subnets.insert(cidr.to_string(), cidr);
            }
        }
    }
    if subnets.is_empty() {
        if let Some(ip) = route_local_ip() {
            if let Some(cidr) = Ipv4Cidr::from_interface(ip) {
                return Ok(vec![cidr]);
            }
        }
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::DiscoveryBindFailed,
            "discovery_subnet",
            "no private IPv4 interface found; provide an explicit private --subnet",
        ));
    }
    Ok(subnets.into_values().collect())
}

pub use discovery_parse::{parse_discovery_packet, parse_discovery_response};

async fn recv_on_socket(
    socket: UdpSocket,
    port: u16,
    subnets: Vec<Ipv4Cidr>,
    allow_loopback_test: bool,
    deadline: tokio::time::Instant,
) -> Vec<(String, Value, u16)> {
    let mut found = Vec::new();
    let mut buffer = [0u8; MAX_DISCOVERY_PACKET];
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline || found.len() >= 512 {
            break;
        }
        let Ok(Ok((size, peer))) =
            tokio::time::timeout_at(deadline, socket.recv_from(&mut buffer)).await
        else {
            break;
        };
        if let Some((id, value)) =
            parse_discovery_packet(&buffer[..size], peer, &subnets, allow_loopback_test)
        {
            found.push((id, value, port));
        }
    }
    found
}

pub async fn discover(options: DiscoveryOptions) -> Result<DiscoveryOutcome, TuyaLocalError> {
    let timeout = if options.fast {
        options.timeout.min(Duration::from_secs(5))
    } else {
        options.timeout
    }
    .clamp(Duration::from_millis(100), Duration::from_secs(30));
    let subnets = select_private_subnets(
        options.subnet.as_deref(),
        options.interface.as_deref(),
        options.test_interfaces.as_deref(),
    )?;
    let started = tokio::time::Instant::now();
    let deadline = started + timeout;
    // Reserve bounded time for the explicit force-scan TCP probe instead of
    // letting UDP receive consume the entire discovery budget.
    let udp_deadline = if options.force_scan {
        started + timeout / 2
    } else {
        deadline
    };
    let ports = options.test_bind_ports.unwrap_or(DISCOVERY_PORTS);
    let mut sockets = Vec::new();
    let mut diagnostics = Vec::new();
    let mut partial_errors = Vec::new();
    for (index, port) in ports.iter().copied().enumerate() {
        let bind_port = port;
        let bind_addr = if options.test_target.is_some() && options.allow_loopback_test {
            SocketAddr::from(([127, 0, 0, 1], bind_port))
        } else {
            SocketAddr::from(([0, 0, 0, 0], bind_port))
        };
        match UdpSocket::bind(bind_addr).await {
            Ok(socket) => {
                let _ = socket.set_broadcast(true);
                let logical_port = DISCOVERY_PORTS[index.min(2)];
                diagnostics.push(PortDiagnostic {
                    port: logical_port,
                    bound: true,
                    error_code: None,
                });
                let probe = port_probe(logical_port)?;
                let targets: Vec<SocketAddr> = if let Some(target) = options.test_target {
                    vec![SocketAddr::new(target.ip(), target.port())]
                } else {
                    subnets
                        .iter()
                        .map(|subnet| {
                            SocketAddr::V4(SocketAddrV4::new(subnet.broadcast(), logical_port))
                        })
                        .collect()
                };
                for target in targets {
                    if let Err(error) = socket.send_to(&probe, target).await {
                        partial_errors.push(format!(
                            "port {} send failed: {}",
                            logical_port,
                            error.kind()
                        ));
                    }
                }
                sockets.push((socket, logical_port));
            }
            Err(error) => {
                let logical_port = DISCOVERY_PORTS[index.min(2)];
                diagnostics.push(PortDiagnostic {
                    port: logical_port,
                    bound: false,
                    error_code: Some(TuyaLocalErrorCode::DiscoveryBindFailed.as_str()),
                });
                partial_errors.push(format!(
                    "port {} bind failed: {}",
                    logical_port,
                    error.kind()
                ));
            }
        }
    }
    if sockets.is_empty() {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::DiscoveryBindFailed,
            "discovery_bind",
            format!(
                "could not bind any Tuya discovery UDP port: {}",
                partial_errors.join("; ")
            ),
        ));
    }
    let mut tasks = Vec::new();
    for (socket, port) in sockets {
        let subnets_clone = subnets.clone();
        let allow = options.allow_loopback_test;
        tasks.push(tokio::spawn(async move {
            recv_on_socket(socket, port, subnets_clone, allow, udp_deadline).await
        }));
    }
    let mut received = Vec::new();
    for task in tasks {
        if let Ok(mut items) = task.await {
            received.append(&mut items);
        }
    }
    type DiscoveryEntry = (String, String, String, String, u16);
    let mut grouped: BTreeMap<String, Vec<DiscoveryEntry>> = BTreeMap::new();
    for (id, value, port) in received {
        let ip = value
            .get("ip")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let version = value
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let product_key = value
            .get("productKey")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let entry = grouped.entry(id.clone()).or_default();
        if !entry.iter().any(
            |(_, existing_ip, existing_version, existing_key, existing_port)| {
                existing_ip == &ip
                    && existing_version == &version
                    && existing_key == &product_key
                    && existing_port == &port
            },
        ) {
            entry.push((id, ip, version, product_key, port));
        }
    }
    let mut candidates = Vec::new();
    for entries in grouped.values() {
        let distinct_ips: BTreeSet<&str> = entries.iter().map(|entry| entry.1.as_str()).collect();
        let conflict = distinct_ips.len() > 1;
        if conflict {
            partial_errors.push(format!(
                "conflicting discovery identity/IP claims observed for native id ({} addresses)",
                distinct_ips.len()
            ));
        }
        for (id, ip, version, product_key, port) in entries {
            candidates.push(DiscoveryCandidate {
                id: id.clone(),
                ip: ip.clone(),
                version: version.clone(),
                source: if *port == 7000 {
                    "udp7000_6699"
                } else {
                    "udp_broadcast"
                }
                .into(),
                port: *port,
                product_key: product_key.clone(),
                verified: false,
                identity_confidence: if conflict {
                    "conflict"
                } else {
                    "unverified_candidate"
                }
                .into(),
                conflict,
                tcp_open: false,
            });
        }
    }
    if options.force_scan {
        let scan_text = options
            .scan_subnet
            .as_deref()
            .or(options.subnet.as_deref())
            .map(str::to_owned);
        let scan_cidr = match scan_text {
            Some(value) => if let Some(parsed) = Ipv4Cidr::parse(&value) {
                Some(parsed)
            } else if options.allow_loopback_test {
                value
                    .strip_suffix("/32")
                    .and_then(|ip| ip.parse::<Ipv4Addr>().ok())
                    .filter(|ip| ip.is_loopback())
                    .map(Ipv4Cidr::from_loopback_test)
            } else {
                None
            }
            .ok_or_else(|| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::InvalidRequest,
                    "force_scan",
                    "force-scan requires an explicit private IPv4 /24-/32 subnet",
                )
            })?
            .into(),
            None => subnets.first().copied(),
        };
        if let Some(cidr) = scan_cidr {
            let max_hosts = options.max_scan_hosts.clamp(1, 1024);
            let concurrency = options.scan_concurrency.clamp(1, 64);
            let addresses: Vec<Ipv4Addr> = cidr
                .addresses()
                .filter(|ip| !options.skip_tcp_ips.contains(ip))
                .take(max_hosts)
                .collect();
            let open = probe_tcp_open(addresses, concurrency, duration_until(deadline)).await;
            for ip in open {
                if let Some(candidate) = candidates
                    .iter_mut()
                    .find(|candidate| candidate.ip == ip.to_string())
                {
                    candidate.tcp_open = true;
                } else {
                    candidates.push(DiscoveryCandidate {
                        id: String::new(),
                        ip: ip.to_string(),
                        version: String::new(),
                        source: "force_scan".into(),
                        port: DEVICE_PORT,
                        product_key: String::new(),
                        verified: false,
                        identity_confidence: "open_port_only_unverified".into(),
                        conflict: false,
                        tcp_open: true,
                    });
                }
            }
        }
    }
    Ok(DiscoveryOutcome {
        candidates,
        port_diagnostics: diagnostics,
        partial_errors,
        subnets: subnets.iter().map(|subnet| subnet.to_string()).collect(),
    })
}

fn duration_until(deadline: tokio::time::Instant) -> Duration {
    deadline.saturating_duration_since(tokio::time::Instant::now())
}

async fn probe_tcp_open(
    addresses: Vec<Ipv4Addr>,
    concurrency: usize,
    deadline: Duration,
) -> Vec<Ipv4Addr> {
    use futures_util::stream::{self, StreamExt};
    let end = tokio::time::Instant::now() + deadline.min(Duration::from_secs(10));
    let mut results = Vec::new();
    let mut stream = stream::iter(addresses).map(|ip| async move {
        let remaining = end.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match tokio::time::timeout(remaining, tokio::net::TcpStream::connect((ip, DEVICE_PORT)))
            .await
        {
            Ok(Ok(_stream)) => Some(ip),
            _ => None,
        }
    });
    let mut in_flight = futures_util::stream::FuturesUnordered::new();
    while let Some(next) = stream.next().await {
        in_flight.push(next);
        if in_flight.len() >= concurrency {
            if let Some(Some(ip)) = in_flight.next().await {
                results.push(ip);
            }
        }
        if tokio::time::Instant::now() >= end {
            break;
        }
    }
    while let Some(item) = in_flight.next().await {
        if let Some(ip) = item {
            results.push(ip);
        }
    }
    results
}

/// Compatibility/raw test seam used by the existing API unit tests.
pub async fn discover_on_udp_inner(
    target: SocketAddr,
    port: u16,
    source_port: u16,
    subnet: &str,
    allow_loopback_test: bool,
) -> Result<Vec<Value>, TuyaLocalError> {
    let cidr = Ipv4Cidr::parse(subnet)
        .or_else(|| {
            if allow_loopback_test && subnet.starts_with("127.") {
                let ip: Ipv4Addr = subnet.split('/').next()?.parse().ok()?;
                Some(Ipv4Cidr {
                    network: u32::from(ip),
                    prefix: 8,
                })
            } else {
                None
            }
        })
        .ok_or_else(|| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "discovery_subnet",
                "invalid subnet",
            )
        })?;
    let bind_addr = if allow_loopback_test && target.ip().is_loopback() {
        SocketAddr::from(([127, 0, 0, 1], source_port))
    } else {
        SocketAddr::from(([0, 0, 0, 0], source_port))
    };
    let socket = UdpSocket::bind(bind_addr).await.map_err(|error| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::DiscoveryBindFailed,
            "discovery_bind",
            error.to_string(),
        )
    })?;
    let _ = socket.set_broadcast(true);
    let probe = port_probe(port)?;
    socket
        .send_to(&probe, SocketAddr::new(target.ip(), port))
        .await
        .map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::LanUnreachable,
                "discovery_send",
                error.to_string(),
            )
        })?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    let mut devices = BTreeMap::new();
    let mut buffer = [0u8; MAX_DISCOVERY_PACKET];
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline || devices.len() >= 256 {
            break;
        }
        let Ok(Ok((size, peer))) =
            tokio::time::timeout_at(deadline, socket.recv_from(&mut buffer)).await
        else {
            break;
        };
        if let Some((id, value)) = parse_discovery_packet(
            &buffer[..size],
            peer,
            &[cidr],
            allow_loopback_test && target.ip().is_loopback(),
        ) {
            devices.insert(id, value);
        }
    }
    Ok(devices.into_values().collect())
}

#[cfg(test)]
#[path = "../test/discovery.rs"]
mod tests;
