# Generic MQTT Contract (v1)

Northbound MQTT is optional and disabled until configured (`PUT
/api/v1/integrations/mqtt` or `ruangkit-core integration configure-mqtt`).
Base topic: `{topicRoot}/{coreId}` (default `ruangkit/v1/gateways`), distinct
from legacy `ruangkit/v1/cores/{coreKey}/...`. MQTT 3.1.1 baseline; use TLS for
all WAN/public brokers, and authenticate LAN brokers. Machine-readable schema:
[`../../ruangkit-core/contracts/asyncapi.yaml`](../../ruangkit-core/contracts/asyncapi.yaml)
and fixtures in [`../../ruangkit-core/contracts/fixtures/`](../../ruangkit-core/contracts/fixtures/).

| Relative topic | Direction | QoS | Retain | Payload |
|---|---|---:|---|---|
| `availability` | Core -> broker | 1 | yes | `online`/`offline` (LWT offline retained) |
| `devices/{deviceId}/info` | Core -> clients | 1 | yes | redacted metadata/capabilities |
| `devices/{deviceId}/state` | Core -> clients | 1 | yes | confirmed state/revision/timestamps |
| `devices/{deviceId}/availability` | Core -> clients | 1 | yes | `online` or `offline` (unknown/stale mapped offline) |
| `devices/{deviceId}/set` | client -> Core | 1 | **no** | typed command JSON |
| `devices/{deviceId}/ack` | Core -> clients | 1 | no | requestId/status/error, no secrets |
| `devices/{deviceId}/event` | Core -> clients | 1 | no | transient action events |
| `devices/{deviceId}/removed` | Core -> clients | 1 | no | lifecycle removal notification |
| `ha/{deviceId}/{entityId}/set` | HA -> Core | 1 | no | HA entity command |
| `ha/{deviceId}/{entityId}/state` | Core -> HA | 1 | yes (state) / no (event) | HA state payload |

## Commands and acknowledgements

```json
{"requestId":"a-client-generated-unique-id","capability":"brightness","value":80}
```

- `requestId` required (1-128 printable chars), unique per principal; repeating
  the same device/capability/value returns the prior command, a conflicting
  payload returns HTTP 409 for REST and an error ack for MQTT.
- Optional `endpoint`, `expiresAt` (RFC 3339, within 1 hour), `timestamp`
  (bounded 300s clock skew), `deviceId`/`coreId` only if matching topic/core.
- Retained inbound commands are rejected. Existing subscribers of brokers
  without retain enforcement should subscribe with `retainHandling=1` where
  supported; MQTT 3.1.1 cannot guarantee removal of the RETAIN flag on live
  forwarded messages.
- `ack` statuses: `accepted`, `dispatched`, `confirmed`, `failed`, `timeout`,
  `unknown`. Broker PUBACK only means transport receipt, not physical success.
  A final ack is published for MQTT-originated commands when terminal.
- QoS 1 may duplicate; command journal idempotency and state revisions absorb
  duplicates. There is no exactly-once physical actuation claim.

## Client examples

```bash
# observe
mosquitto_sub -h broker.local -p 1883 -u observer -P "$OBS_PASSWORD" \
  -t 'ruangkit/v1/gateways/+/availability' \
  -t 'ruangkit/v1/gateways/+/devices/+/state' \
  -t 'ruangkit/v1/gateways/+/devices/+/availability' -v

# control (requires writer ACL to devices/+/set)
mosquitto_pub -h broker.local -p 1883 -u controller -P "$CTRL_PASSWORD" -q 1 \
  -t "ruangkit/v1/gateways/$CORE_ID/devices/$DEVICE_ID/set" \
  -m '{"requestId":"manual-1","capability":"power","value":true}'

# read the correlated ack
mosquitto_sub -h broker.local -p 1883 -u observer -P "$OBS_PASSWORD" \
  -t "ruangkit/v1/gateways/$CORE_ID/devices/$DEVICE_ID/ack" -C 1
```

See also: [Mosquitto ACL example](mosquitto-acl.example),
[Node-RED flow](node-red-flow.json), [openHAB Thing](openhab-mqtt-thing.md),
[Home Assistant](home-assistant.md).
