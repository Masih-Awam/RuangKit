# Home Assistant Native MQTT Discovery

Requires the optional northbound MQTT integration (same broker as HA's native
MQTT integration). No HACS/custom component, HA token or REST API is used.
Enable with `PUT /api/v1/integrations/home-assistant` or
`ruangkit-core integration configure-ha --enable` after MQTT is enabled
(default off). Defaults: discovery prefix `homeassistant`, birth/status topic
`homeassistant/status`, Zigbee export off.

## Entities generated

- Power-only writable device -> `switch` (`ON`/`OFF`).
- Writable/readable power + brightness/color -> JSON `light`:
  `{"state":"ON","brightness":128}` (HA 0-255 <-> canonical 0-100 rounded;
  canonical = round(ha*100/255), HA = round(canonical*255/100)),
  `color_temp_kelvin`, `color: {r,g,b}` when capabilities exist.
- temperature/humidity/battery/power/energy/voltage/current -> `sensor` with
  official units/device_class/state_class (`energy` = `total_increasing`).
- contact -> `binary_sensor` device_class `door` (canonical `true` = closed,
  translated to HA `OFF`; open -> `ON`); occupancy -> `binary_sensor`
  `occupancy` (`ON` = occupied).
- action/event capabilities -> `event` entity with `event_types` from the
  capability enum; published transiently (`{"event_type":"single"}`), never
  retained and never a persistent binary sensor.

Config topics: `<prefix>/<component>/<coreId>/<deviceId>_<entityId>/config`
(retained), unique IDs contain `coreId`, device ID, endpoint and entity — safe
across renames. Availability uses gateway `.../availability` and device
`.../devices/{id}/availability` with `availability_mode: all`; gateway online
does not imply device online. Unknown/stale state is never published as
false/zero.

## Lifecycle

- Core connects: publishes gateway `online` retained, discovery configs, state
  and device availability; subscribes to `<prefix>/...` birth topic and
  republishes after a bounded debounce/jitter when HA publishes `online`.
- Core/HA/broker restarts in any order: reconnect republishes the full desired
  snapshot; retained configs/states remain valid.
- Removal/disable/capability removal/prefix change: owned discovery and state
  topics are published with empty retained payloads using the persisted
  `ha_discovery_manifest`. Pending cleanup is retried on reconnect. Core never
  deletes Z2M-owned topics.
- Zigbee2MQTT duplicate prevention: Zigbee devices default to no Core HA
  export. Opt in globally with `exportZigbee=true` or per device via
  `POST /api/v1/admin/devices/{id}/ha-export {"enabled":true}` while
  disambiguating Z2M's own discovery; never run both for the same device.
- Two Core instances sharing a broker are isolated by `coreId` in topic and
  unique IDs.

## Verification

Unit/contract tests cover discovery configs, state/command translation,
brightness rounding, contact semantics, availability, cleanup manifests,
duplicate-default behavior and the supplied fixtures (including
`test/contract/mqtt_contract.rs`).

A real Home Assistant runtime integration script is provided:
`npm run test:homeassistant` (`scripts/home-assistant-runtime-test.mjs`).
It requires podman (or Docker with `RUANGKIT_CONTAINER_RUNTIME=docker`) and
pinned image references via `RUANGKIT_MOSQUITTO_IMAGE` and
`RUANGKIT_HOMEASSISTANT_IMAGE`. It starts Mosquitto with authentication/ACLs,
Home Assistant (pinned 2026.12.4 image) and Mosquitto 2.1.4 (containers run as isolated uid 1883 with writable config directories because Mosquitto 2.1 no longer recursively chowns bind-mounts), configures the HA MQTT integration via
config flow, and verifies:

- discovery of a JSON light entity from Core retained discovery,
- canonical brightness 80% -> HA brightness 204,
- HA `light.turn_on` service call -> Core command router -> local MQTT command
  (HA 128 -> canonical 50%),
- confirmed local state round trip back to HA (canonical 50% -> HA 128),
- disabling HA export clears discovery and removes the HA entity.

The script passed against the pinned images in the implementation environment;
The manually dispatched workflow `.github/workflows/runtime-integration.yml` runs it.
