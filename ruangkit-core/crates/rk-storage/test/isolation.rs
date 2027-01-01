use super::*;
use crate::secret_store::SecretStore;
use std::path::Path;

fn memory_db() -> Connection {
    let store = SecretStore::from_environment(true).unwrap();
    crate::persistence::open_with_secrets(Path::new(":memory:"), &store).unwrap()
}

#[test]
fn same_native_id_creates_two_independent_canonical_devices() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    db.execute(
        "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dps_json,online,enabled,updated_at) VALUES('same-native','enc','192.168.1.10','3.3','Local Name','{\"1\":true}',1,1,'2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,ip,status_json,updated_at) VALUES('same-native','Cloud Name','wnykq','IR',1,'','[{\"code\":\"switch_1\",\"value\":true}]','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    sync_legacy_devices(&db, &core_id).unwrap();
    let local = device_id_for_binding(&db, ADAPTER_TUYA_LOCAL, "same-native", "")
        .unwrap()
        .unwrap();
    let cloud = device_id_for_binding(&db, ADAPTER_TUYA_CLOUD, "same-native", "")
        .unwrap()
        .unwrap();
    assert_ne!(local, cloud);
    sync_legacy_devices(&db, &core_id).unwrap();
    assert_eq!(
        device_id_for_binding(&db, ADAPTER_TUYA_LOCAL, "same-native", "")
            .unwrap()
            .unwrap(),
        local
    );
    assert_eq!(
        device_id_for_binding(&db, ADAPTER_TUYA_CLOUD, "same-native", "")
            .unwrap()
            .unwrap(),
        cloud
    );
}

#[test]
fn associate_binding_and_profiles_reject_tuya_mixing_but_preserve_rows() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let (cloud_device, _) = ensure_binding(
        &db,
        ADAPTER_TUYA_CLOUD,
        "cloud-native",
        "",
        PRIORITY_TUYA_CLOUD,
        "Cloud",
        "",
        "",
        "",
    )
    .unwrap();
    let error = associate_binding(
        &db,
        &cloud_device,
        ADAPTER_TUYA_LOCAL,
        "cloud-native",
        "",
        None,
    )
    .unwrap_err();
    assert!(error.contains("TUYA_BINDING_CONFLICT"));
    assert_eq!(load_device_bindings(&db, &cloud_device).unwrap().len(), 1);
    let profile = serde_json::json!({
        "capabilities": [
            { "id": "power", "kind": "property", "access": "read_write", "valueType": "boolean", "mapping": { "tuya_local": { "dp": 1 } } },
            { "id": "brightness", "kind": "property", "access": "read_write", "valueType": "number", "mapping": { "tuya_cloud": { "code": "brightness" } } }
        ]
    });
    let error = set_device_profile(&db, &core_id, &cloud_device, &profile).unwrap_err();
    assert!(error.contains("not bound") || error.contains("TUYA_BINDING_CONFLICT"));
    assert!(load_capabilities(&db, &cloud_device).unwrap().is_empty());
    // Malformed pre-existing mixed rows fail closed without deletion.
    db.execute(
        "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,'tuya_local','cloud-native','',10,'2026-01-01T00:00:00Z')",
        [&cloud_device],
    )
    .unwrap();
    assert!(binding_conflict(&db, &cloud_device).unwrap().is_some());
    assert!(refresh_legacy_state(&db, &core_id, &cloud_device).is_err());
    assert_eq!(load_device_bindings(&db, &cloud_device).unwrap().len(), 2);
    sync_legacy_devices(&db, &core_id).unwrap();
    assert_eq!(load_device_bindings(&db, &cloud_device).unwrap().len(), 2);
}

#[test]
fn authoritative_cloud_key_lookup_is_explicit_and_local_only_lookup_is_separate() {
    let db = memory_db();
    db.execute(
        "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,updated_at) VALUES('same','local-enc','192.168.1.2','3.3','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,local_key,updated_at) VALUES('same','Cloud','cloud-enc','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    assert_eq!(
        lookup_local_encrypted_key(&db, "same").unwrap().as_deref(),
        Some("local-enc")
    );
    assert_eq!(
        lookup_cloud_encrypted_key(&db, "same").unwrap().as_deref(),
        Some("cloud-enc")
    );
}
