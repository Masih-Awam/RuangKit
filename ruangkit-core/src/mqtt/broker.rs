use super::{core_topics, BrokerSettings};
use rumqttc::{AsyncClient, EventLoop, LastWill, MqttOptions, QoS, TlsConfiguration, Transport};
use std::time::Duration;

pub fn parse_cloud_broker(url: &str) -> Result<BrokerSettings, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid broker URL")?;
    if parsed.scheme() != "mqtts" && parsed.scheme() != "wss" {
        return Err("cloud broker requires mqtts:// or wss:// TLS transport".into());
    }
    let host = parsed.host_str().ok_or("missing broker host")?.to_owned();
    let websocket_path = if parsed.scheme() == "wss" {
        let mut path = parsed.path().to_owned();
        if let Some(query) = parsed.query() {
            path.push('?');
            path.push_str(query);
        }
        Some(path)
    } else {
        None
    };
    let private_literal = host.parse::<std::net::IpAddr>().is_ok_and(|ip| match ip {
        std::net::IpAddr::V4(v) => {
            v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_multicast()
        }
        std::net::IpAddr::V6(v) => {
            v.is_loopback()
                || v.is_unspecified()
                || v.is_unique_local()
                || v.is_unicast_link_local()
                || v.is_multicast()
        }
    });
    if host.eq_ignore_ascii_case("localhost") || private_literal {
        return Err("broker address must be public".into());
    }
    Ok(BrokerSettings {
        host,
        port: parsed.port().unwrap_or(if parsed.scheme() == "mqtts" {
            8883
        } else {
            443
        }),
        tls: true,
        client_id: format!("ruangkit-{}", uuid::Uuid::new_v4()),
        websocket_path,
    })
}

pub async fn validate_public_broker(
    settings: &BrokerSettings,
) -> Result<Vec<std::net::SocketAddr>, String> {
    let addresses: Vec<_> = tokio::net::lookup_host((settings.host.as_str(), settings.port))
        .await
        .map_err(|_| "broker host lookup failed")?
        .collect();
    validate_public_answers(addresses)
}

pub(crate) fn validate_public_answers(
    addresses: Vec<std::net::SocketAddr>,
) -> Result<Vec<std::net::SocketAddr>, String> {
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("broker DNS must resolve only to public addresses".into());
    }
    let mut unique = addresses;
    unique.sort_unstable();
    unique.dedup();
    Ok(unique)
}

fn public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_multicast()
                || v.is_broadcast()
                || (v.octets()[0] == 100 && (64..=127).contains(&v.octets()[1])))
        }
        std::net::IpAddr::V6(v) => {
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_unique_local()
                || v.is_unicast_link_local()
                || v.is_multicast()
                || v.to_ipv4_mapped()
                    .is_some_and(|mapped| !public_ip(mapped.into())))
        }
    }
}

pub fn client(
    settings: &BrokerSettings,
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
) -> (AsyncClient, EventLoop) {
    client_inner(settings, username, password, core_key, None)
        .expect("unpinned MQTT client configuration is valid")
}

pub fn client_with_pinned_addresses(
    settings: &BrokerSettings,
    approved_addresses: &[std::net::SocketAddr],
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
) -> Result<(AsyncClient, EventLoop), String> {
    if approved_addresses.is_empty() {
        return Err("approved broker address list must not be empty".into());
    }
    if approved_addresses
        .iter()
        .any(|address| address.port() != settings.port || !public_ip(address.ip()))
    {
        return Err("approved broker address is not public or has the wrong port".into());
    }
    client_inner(
        settings,
        username,
        password,
        core_key,
        Some(approved_addresses),
    )
}

fn client_inner(
    settings: &BrokerSettings,
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
    pinned_addresses: Option<&[std::net::SocketAddr]>,
) -> Result<(AsyncClient, EventLoop), String> {
    let broker_address = if let Some(path) = &settings.websocket_path {
        let host = if settings.host.contains(':') {
            format!("[{}]", settings.host)
        } else {
            settings.host.clone()
        };
        format!("wss://{host}:{}{path}", settings.port)
    } else {
        settings.host.clone()
    };
    let mut options = MqttOptions::new(&settings.client_id, broker_address, settings.port);
    if let Some(addresses) = pinned_addresses {
        options
            .set_pinned_broker_addrs(addresses.to_vec())
            .map_err(str::to_owned)?;
    }
    if let Some(user) = username {
        options.set_credentials(user, password.unwrap_or(""));
    }
    if settings.websocket_path.is_some() {
        options.set_transport(Transport::Wss(TlsConfiguration::default()));
    } else if settings.tls {
        options.set_transport(Transport::Tls(TlsConfiguration::default()));
    }
    if let Ok(topics) = core_topics(core_key) {
        options.set_last_will(LastWill::new(
            topics[0].clone(),
            serde_json::json!({"online":false,"coreKey":core_key,"timestamp":chrono::Utc::now().to_rfc3339()}).to_string(),
            QoS::AtLeastOnce,
            true,
        ));
    }
    options.set_keep_alive(Duration::from_secs(30));
    Ok(AsyncClient::new(options, 512))
}
