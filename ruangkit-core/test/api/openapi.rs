use super::*;

#[tokio::test]
async fn openapi_contains_real_schemas_security_and_error_responses() {
    let Json(doc) = super::openapi().await;
    let paths = doc["paths"].as_object().unwrap();
    for path in [
        "/api/v1/devices",
        "/api/v1/devices/{id}",
        "/api/v1/devices/{id}/state",
        "/api/v1/devices/{id}/command",
        "/api/v1/commands/{id}",
        "/api/v1/adapters",
        "/api/v1/capabilities",
        "/api/v1/integrations",
        "/api/v1/integrations/mqtt",
        "/api/v1/integrations/home-assistant",
        "/api/v1/tokens",
        "/api/v1/admin/devices/{id}/profile",
        "/api/v1/admin/devices/{id}/restore",
        "/api/v1/admin/devices/{id}/ha-export",
        "/api/v1/admin/devices/generic-mqtt",
        "/api/v1/admin/devices/associate",
    ] {
        assert!(paths.contains_key(path), "missing OpenAPI path {path}");
    }
    // Every new protected operation declares bearer security.
    for path in [
        "/api/v1/devices",
        "/api/v1/devices/{id}/command",
        "/api/v1/commands/{id}",
        "/api/v1/adapters",
        "/api/v1/integrations/mqtt",
        "/api/v1/admin/devices/generic-mqtt",
    ] {
        let item = &paths[path];
        let operation = item
            .as_object()
            .unwrap()
            .iter()
            .find(|(method, _)| matches!(method.as_str(), "get" | "post" | "put" | "delete"))
            .map(|(_, operation)| operation)
            .unwrap();
        assert!(
            operation["security"]
                .as_array()
                .is_some_and(|security| security
                    .iter()
                    .any(|entry| entry.get("BearerAuth").is_some())),
            "{path} lacks bearer security"
        );
    }
    let command = &paths["/api/v1/devices/{id}/command"]["post"];
    let responses = command["responses"].as_object().unwrap();
    for code in ["202", "400", "401", "403", "404", "409", "422", "503"] {
        assert!(
            responses.contains_key(code),
            "command missing {code} response"
        );
    }
    assert_eq!(
        command["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/CommandRequest"
    );
    let schemas = doc["components"]["schemas"].as_object().unwrap();
    let command_props = schemas["CommandRequest"]["properties"].as_object().unwrap();
    for field in ["requestId", "capability", "value", "endpoint", "expiresAt"] {
        assert!(
            command_props.contains_key(field),
            "CommandRequest missing {field}"
        );
    }
    let device_props = schemas["DeviceView"]["properties"].as_object().unwrap();
    for field in [
        "coreId",
        "id",
        "name",
        "adapter",
        "type",
        "capabilities",
        "availability",
        "revision",
        "state",
        "observedAt",
    ] {
        assert!(
            device_props.contains_key(field),
            "DeviceView missing {field}"
        );
    }
    let capability_props = schemas["Capability"]["properties"].as_object().unwrap();
    for field in [
        "id",
        "kind",
        "access",
        "valueType",
        "unit",
        "min",
        "max",
        "step",
        "enum",
        "deviceClass",
    ] {
        assert!(
            capability_props.contains_key(field),
            "Capability missing {field}"
        );
    }
    let mqtt_props = schemas["MqttIntegrationRequest"]["properties"]
        .as_object()
        .unwrap();
    for field in ["enabled", "brokerUrl", "username", "password", "topicRoot"] {
        assert!(
            mqtt_props.contains_key(field),
            "MqttIntegrationRequest missing {field}"
        );
    }
    assert!(doc["components"]["securitySchemes"]["BearerAuth"].is_object());
    assert_eq!(doc["info"]["title"], "RuangKit Core API");
    // Existing legacy routes stay documented for compatibility.
    assert!(paths.contains_key("/api/v1/state"));
    assert!(paths.contains_key("/api/v1/tuya/cloud/sync"));
    assert!(paths.contains_key("/api/v1/zigbee/command"));
}
