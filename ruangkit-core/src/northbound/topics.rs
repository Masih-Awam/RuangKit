use super::*;

pub fn gateway_base(topic_root: &str, core_id: &str) -> String {
    format!("{}/{}", topic_root.trim_end_matches('/'), core_id)
}

pub fn parse_device_set_topic(base: &str, topic: &str) -> Option<String> {
    let rest = topic.strip_prefix(base)?.strip_prefix("/devices/")?;
    let segments: Vec<&str> = rest.split('/').collect();
    if segments.len() != 2 || segments[1] != "set" {
        return None;
    }
    let device_id = segments[0];
    if !crate::domain::valid_device_id(device_id) {
        return None;
    }
    Some(device_id.to_owned())
}

pub fn parse_ha_set_topic(base: &str, topic: &str) -> Option<(String, String)> {
    let rest = topic.strip_prefix(base)?.strip_prefix("/ha/")?;
    let segments: Vec<&str> = rest.split('/').collect();
    if segments.len() != 3 || segments[2] != "set" {
        return None;
    }
    let device_id = segments[0];
    let entity_id = segments[1];
    if !crate::domain::valid_device_id(device_id) || entity_id.is_empty() || entity_id.len() > 64 {
        return None;
    }
    Some((device_id.to_owned(), entity_id.to_owned()))
}

pub fn device_cleanup_topics(base: &str, device_id: &str) -> Vec<String> {
    vec![
        format!("{base}/devices/{device_id}/info"),
        format!("{base}/devices/{device_id}/state"),
        format!("{base}/devices/{device_id}/availability"),
    ]
}

pub fn enqueue_cleanup_topics(db: &Connection, topics: &[String]) -> Result<(), String> {
    let now = now_iso();
    for topic in topics {
        if registry::validate_device_topic(topic).is_err() {
            continue;
        }
        db.execute(
            "INSERT OR IGNORE INTO mqtt_pending_cleanup(topic,created_at) VALUES(?1,?2)",
            params![topic, now],
        )
        .map_err(|error| format!("could not persist MQTT cleanup topic: {error}"))?;
    }
    Ok(())
}

pub fn enqueue_device_cleanup(
    db: &Connection,
    core_id: &str,
    topic_root: &str,
    device_id: &str,
) -> Result<(), String> {
    let base = gateway_base(topic_root, core_id);
    let mut topics = device_cleanup_topics(&base, device_id);
    let manifest_topics: Vec<String> = {
        let mut statement = db
            .prepare("SELECT topic FROM ha_discovery_manifest WHERE device_id=?1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([device_id], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    topics.extend(manifest_topics);
    topics.push(format!("{base}/devices/{device_id}/removed"));
    enqueue_cleanup_topics(db, &topics)
}

/// Move all owned HA manifest topics into pending cleanup (used when the
/// broker connection is disabled before the disconnect can clear retained
/// discovery/state messages). Returns the moved topics.
pub fn move_manifest_to_cleanup(db: &Connection) -> Result<Vec<String>, String> {
    let topics: Vec<String> = {
        let mut statement = db
            .prepare("SELECT topic FROM ha_discovery_manifest ORDER BY topic")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    enqueue_cleanup_topics(db, &topics)?;
    db.execute("DELETE FROM ha_discovery_manifest", [])
        .map_err(|error| error.to_string())?;
    Ok(topics)
}
