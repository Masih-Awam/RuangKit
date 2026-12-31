use super::*;

#[tokio::test]
async fn sentinel_secrets_do_not_cross_http_surfaces_and_cloud_changes_leave_local_isolated() {
    let state = test_state();
    let local_key_sentinel = "SENTINEL_LOCAL_KEY_0123456789";
    let cloud_secret_sentinel = "SENTINEL_CLOUD_SECRET_0123456789";
    let cloud_key_sentinel = "SENTINEL_CLOUD_DEVICE_KEY_0123456789";
    let local_ir_sentinel = "SENTINEL_LOCAL_IR_RAW_202";
    let cloud_ir_sentinel = "SENTINEL_CLOUD_IR_RAW";
    let mqtt_password_sentinel = "SENTINEL_MQTT_PASSWORD_0123456789";
    let canonical = {
        let db = state.db.lock().await;
        let encrypted_local = state.secrets.encrypt(local_key_sentinel).unwrap();
        let encrypted_cloud = state.secrets.encrypt(cloud_key_sentinel).unwrap();
        let encrypted_secret = state.secrets.encrypt(cloud_secret_sentinel).unwrap();
        let encrypted_mqtt = state.secrets.encrypt(mqtt_password_sentinel).unwrap();
        db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,updated_at,ir_profile) VALUES('local-sentinel',?1,'192.168.10.30','3.3','Local Sentinel',0,'',?2,1,1,'ready','2026-01-01T00:00:00Z','wifi_system_dp201_202_v1')",
            rusqlite::params![
                encrypted_local,
                json!({"1": true, "201": "{\"control\":\"study\"}", "202": local_ir_sentinel}).to_string()
            ],
        )
        .unwrap();
        let (canonical, _) = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_LOCAL,
            "local-sentinel",
            "",
            10,
            "Local Sentinel",
            "",
            "",
            "",
        )
        .unwrap();
        db.execute(
            "INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,config_revision,updated_at) VALUES('default','sg','client-sentinel',?1,'uid',1,'ready',1,'2026-01-01T00:00:00Z')",
            [encrypted_secret],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,local_key,account_revision,updated_at) VALUES('cloud-sentinel','Cloud Sentinel','cz','p',1,?1,?2,1,'2026-01-01T00:00:00Z')",
            rusqlite::params![
                json!([{"code":"switch_1","value":true},{"code":"ir_send","value":cloud_ir_sentinel}]).to_string(),
                encrypted_cloud
            ],
        )
        .unwrap();
        let _ = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            "cloud-sentinel",
            "",
            90,
            "Cloud Sentinel",
            "",
            "",
            "",
        )
        .unwrap();
        db.execute(
            "INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default','mqtt://192.168.10.2:1883','u',?1,'2026-01-01T00:00:00Z')",
            [encrypted_mqtt.clone()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default','mqtts://broker.example:8883','u',?1,?2,120,'2026-01-01T00:00:00Z')",
            rusqlite::params![encrypted_mqtt, state.secrets.encrypt("core_sentinel_key_0123456789abcdef").unwrap()],
        )
        .unwrap();
        canonical
    };
    let sentinels = [
        local_key_sentinel,
        cloud_secret_sentinel,
        cloud_key_sentinel,
        local_ir_sentinel,
        cloud_ir_sentinel,
        mqtt_password_sentinel,
    ];
    for path in [
        "/api/v1/state".to_owned(),
        "/api/v1/tuya/local/status".to_owned(),
        "/api/v1/tuya/local/diagnostics".to_owned(),
        "/api/v1/admin/db?table=tuya_local_devices".to_owned(),
        "/api/v1/admin/db?table=tuya_cloud_devices".to_owned(),
        "/api/v1/admin/db?table=tuya_cloud_config".to_owned(),
        "/api/v1/admin/db?table=mqtt_config".to_owned(),
        "/api/v1/admin/db?table=cloud_mqtt_config".to_owned(),
    ] {
        let (status, value, _) = call(&state, Method::GET, &path, Some(ADMIN), None).await;
        assert_eq!(status, StatusCode::OK, "{path}: {value}");
        let text = value.to_string();
        for sentinel in sentinels {
            assert!(!text.contains(sentinel), "{path} leaked {sentinel}: {text}");
        }
    }
    for command in [
        "status",
        "tuya list",
        "tuya cloud",
        "db read tuya_local_devices 10",
        "db read tuya_cloud_devices 10",
        "db read tuya_cloud_config 10",
        "db read mqtt_config 10",
    ] {
        let (status, value, _) = call(
            &state,
            Method::POST,
            "/api/v1/admin/console",
            Some(ADMIN),
            Some(json!({"command": command})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{command}: {value}");
        let text = value.to_string();
        for sentinel in sentinels {
            assert!(
                !text.contains(sentinel),
                "console {command} leaked {sentinel}: {text}"
            );
        }
    }
    // State projection exposes the canonical Local capability metadata only
    // when explicitly mapped; this unmapped local sentinel remains display-only.
    let (_, state_body, _) = call(&state, Method::GET, "/api/v1/state", Some(ADMIN), None).await;
    let local_row = state_body["tuyaLocalDevices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["deviceId"] == "local-sentinel")
        .unwrap();
    assert_eq!(local_row["deviceId"], "local-sentinel");
    assert_eq!(local_row["capabilities"].as_array().unwrap().len(), 0);
    assert!(!state_body.to_string().contains(local_ir_sentinel));
    let _ = canonical;
    // Rotating Cloud credentials must not rewrite Local enrollment rows.
    let local_before: (String, String, String, String) = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT local_key,ip,name,dps_json FROM tuya_local_devices WHERE device_id='local-sentinel'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap()
    };
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/configure",
        Some(ADMIN),
        Some(json!({"region":"sg","clientId":"client-other","clientSecret":"another-secret","uid":"u2","enabled":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let local_after: (String, String, String, String) = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT local_key,ip,name,dps_json FROM tuya_local_devices WHERE device_id='local-sentinel'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap()
    };
    assert_eq!(local_before, local_after);
    assert!(state.tuya_sessions.lock().await.is_empty());
    state.shutdown_workers().await;
}

#[tokio::test]
async fn state_projection_exposes_only_explicitly_mapped_canonical_capabilities() {
    let state = test_state();
    let local_canonical = {
        let db = state.db.lock().await;
        db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,updated_at,ir_profile) VALUES('mapped-local','enc','192.168.10.40','3.3','Mapped Local',0,'','{}',1,1,'ready','2026-01-01T00:00:00Z','')",
            [],
        )
        .unwrap();
        let (canonical, _) = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_LOCAL,
            "mapped-local",
            "",
            10,
            "Mapped Local",
            "",
            "",
            "",
        )
        .unwrap();
        for (cap, access, value_type) in [
            ("power", "read_write", "boolean"),
            ("temperature", "read_only", "number"),
            ("unmapped", "read_write", "boolean"),
        ] {
            db.execute(
                "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES(?1,'',?2,'property',?3,?4)",
                rusqlite::params![canonical, cap, access, value_type],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_local','{\"dp\":1}')",
            [&canonical],
        )
        .unwrap();
        db.execute(
            "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','temperature','tuya_local','{\"dp\":2}')",
            [&canonical],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES('mapped-cloud','Mapped Cloud','cz','p',1,'[]',1,'2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let (cloud_canonical, _) = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            "mapped-cloud",
            "",
            90,
            "Mapped Cloud",
            "",
            "",
            "",
        )
        .unwrap();
        db.execute(
            "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type,device_class) VALUES(?1,'','power','property','read_write','boolean','switch')",
            [&cloud_canonical],
        )
        .unwrap();
        db.execute(
            "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_cloud','{\"code\":\"switch_1\"}')",
            [&cloud_canonical],
        )
        .unwrap();
        (canonical, cloud_canonical)
    };
    let (status, body, _) = call(&state, Method::GET, "/api/v1/state", Some(ADMIN), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let local = body["tuyaLocalDevices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["deviceId"] == "mapped-local")
        .unwrap();
    assert_eq!(local["canonicalDeviceId"], local_canonical.0);
    let caps = local["capabilities"].as_array().unwrap();
    assert_eq!(caps.len(), 2);
    assert!(caps.iter().any(|cap| cap["id"] == "power"
        && cap["access"] == "read_write"
        && cap["valueType"] == "boolean"));
    assert!(caps
        .iter()
        .any(|cap| cap["id"] == "temperature" && cap["access"] == "read_only"));
    assert!(!caps.iter().any(|cap| cap["id"] == "unmapped"));
    let cloud = body["tuyaCloudDevices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == "mapped-cloud")
        .unwrap();
    assert_eq!(cloud["canonicalDeviceId"], local_canonical.1);
    assert_eq!(cloud["capabilities"][0]["id"], "power");
    assert_eq!(cloud["capabilities"][0]["deviceClass"], "switch");
    state.shutdown_workers().await;
}
