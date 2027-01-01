//! Interface enumeration, private IPv4 CIDR bounds, and subnet selection.
use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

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
        Self::from_loopback_prefix(ip, 32)
    }

    pub(crate) fn from_loopback_prefix(ip: Ipv4Addr, prefix: u8) -> Self {
        Self {
            network: u32::from(ip),
            prefix,
        }
    }

    pub fn parse_bounded_tcp_scan(value: &str) -> Option<Self> {
        Self::parse(value)
    }

    pub fn from_interface(ip: Ipv4Addr) -> Option<Self> {
        Self::from_interface_with_mask(ip, Ipv4Addr::new(255, 255, 255, 0))
    }

    pub fn from_interface_with_mask(ip: Ipv4Addr, mask: Ipv4Addr) -> Option<Self> {
        if !ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() {
            return None;
        }
        let mask_u32 = u32::from(mask);
        let raw_prefix = mask_u32.leading_ones() as u8;
        let contiguous = (8..=32).contains(&raw_prefix)
            && mask_u32
                == if raw_prefix == 32 {
                    u32::MAX
                } else {
                    u32::MAX << (32 - raw_prefix)
                };
        let effective_prefix = if contiguous { raw_prefix } else { 24 };
        let eff_mask = if effective_prefix == 32 {
            u32::MAX
        } else {
            u32::MAX << (32 - effective_prefix)
        };
        Some(Self {
            network: u32::from(ip) & eff_mask,
            prefix: effective_prefix,
        })
    }

    /// Bounds any wider interface CIDR to `/24` around its network base for TCP probing.
    pub fn bounded_tcp_cidr(self) -> Self {
        if self.prefix >= 24 {
            return self;
        }
        Self {
            network: self.network & 0xffff_ff00,
            prefix: 24,
        }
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

pub fn discovery_ip_in_subnet(cidr: &str, raw_ip: &str) -> bool {
    let Ok(ip) = raw_ip.parse::<Ipv4Addr>() else {
        return false;
    };
    let Some(network) = Ipv4Cidr::parse(cidr) else {
        return false;
    };
    network.contains(ip)
}

pub fn discovery_broadcast(cidr: &str) -> Result<SocketAddr, &'static str> {
    let parsed = Ipv4Cidr::parse(cidr)
        .ok_or("Discovery is restricted to private IPv4 subnets of /24 or smaller")?;
    Ok(SocketAddr::from((parsed.broadcast(), 6667)))
}

#[cfg(unix)]
fn enumerate_interface_cidrs() -> Vec<(String, Ipv4Addr, Ipv4Addr)> {
    let mut output = Vec::new();
    unsafe {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut head) != 0 {
            return output;
        }
        let mut current = head;
        while !current.is_null() {
            let entry = &*current;
            let flags = entry.ifa_flags as i32;
            let is_up = (flags & libc::IFF_UP) != 0;
            let is_loopback = (flags & libc::IFF_LOOPBACK) != 0;
            if is_up
                && !is_loopback
                && !entry.ifa_addr.is_null()
                && (*entry.ifa_addr).sa_family as i32 == libc::AF_INET
            {
                let address = &*(entry.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(address.sin_addr.s_addr));
                let mask = if !entry.ifa_netmask.is_null()
                    && (*entry.ifa_netmask).sa_family as i32 == libc::AF_INET
                {
                    let netmask = &*(entry.ifa_netmask as *const libc::sockaddr_in);
                    Ipv4Addr::from(u32::from_be(netmask.sin_addr.s_addr))
                } else {
                    Ipv4Addr::new(255, 255, 255, 0)
                };
                if let Ok(name) = std::ffi::CStr::from_ptr(entry.ifa_name).to_str() {
                    output.push((name.to_owned(), ip, mask));
                }
            }
            current = entry.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    output
}

#[cfg(windows)]
fn enumerate_interface_cidrs() -> Vec<(String, Ipv4Addr, Ipv4Addr)> {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MibIpAddrRow {
        dw_addr: u32,
        dw_index: u32,
        dw_mask: u32,
        dw_bcast_addr: u32,
        dw_reasm_size: u32,
        unused1: u16,
        w_type: u16,
    }
    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetIpAddrTable(p_ip_addr_table: *mut u8, pdw_size: *mut u32, b_order: i32) -> u32;
    }
    let mut size: u32 = 0;
    unsafe {
        GetIpAddrTable(std::ptr::null_mut(), &mut size, 0);
    }
    if size < 4 {
        return Vec::new();
    }
    let mut buf = vec![0u8; size as usize];
    let rc = unsafe { GetIpAddrTable(buf.as_mut_ptr(), &mut size, 0) };
    if rc != 0 {
        return Vec::new();
    }
    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    let row_size = std::mem::size_of::<MibIpAddrRow>();
    let mut output = Vec::new();
    for idx in 0..count {
        let offset = 4 + idx * row_size;
        if offset + row_size > buf.len() {
            break;
        }
        let row =
            unsafe { std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MibIpAddrRow) };
        // Skip deleted (0x0008) or transient (0x0040) Windows IP rows.
        if (row.w_type & 0x0048) != 0 {
            continue;
        }
        let ip = Ipv4Addr::from(row.dw_addr.to_ne_bytes());
        let mask = Ipv4Addr::from(row.dw_mask.to_ne_bytes());
        if !ip.is_loopback() && !ip.is_unspecified() {
            output.push((format!("if_{}", row.dw_index), ip, mask));
        }
    }
    output
}

#[cfg(not(any(unix, windows)))]
fn enumerate_interface_cidrs() -> Vec<(String, Ipv4Addr, Ipv4Addr)> {
    Vec::new()
}

fn route_local_ip() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() && !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

pub fn select_private_subnets_with_cidrs(
    explicit_subnet: Option<&str>,
    interface: Option<&str>,
    injected: Option<&[(String, Ipv4Addr, Ipv4Addr)]>,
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
        .unwrap_or_else(enumerate_interface_cidrs);
    let mut subnets = BTreeMap::<String, Ipv4Cidr>::new();
    for (name, ip, mask) in enumerated {
        if interface.is_some_and(|wanted| wanted != name) {
            continue;
        }
        if let Some(cidr) = Ipv4Cidr::from_interface_with_mask(ip, mask) {
            subnets.insert(cidr.to_string(), cidr);
        }
    }
    if subnets.is_empty() {
        if let Some(wanted) = interface.filter(|value| !value.trim().is_empty()) {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "discovery_interface",
                format!("interface '{wanted}' has no active private IPv4 address"),
            ));
        }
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

pub fn select_private_subnets(
    explicit_subnet: Option<&str>,
    interface: Option<&str>,
    injected: Option<&[(String, Ipv4Addr)]>,
) -> Result<Vec<Ipv4Cidr>, TuyaLocalError> {
    let default_mask = Ipv4Addr::new(255, 255, 255, 0);
    let converted = injected.map(|items| {
        items
            .iter()
            .map(|(name, ip)| (name.clone(), *ip, default_mask))
            .collect::<Vec<_>>()
    });
    select_private_subnets_with_cidrs(explicit_subnet, interface, converted.as_deref())
}
