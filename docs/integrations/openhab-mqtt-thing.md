# openHAB Generic MQTT Thing Example

Create a Generic MQTT Thing using your authenticated broker bridge (openHAB
MQTT binding v4+). Replace `CORE_ID` and `DEVICE_ID`; never put passwords in
thing files (use the binding's secure configuration).

```java
Bridge mqtt:broker:localBroker [ host="broker.local", port=1883, secure=false, username="openhab", password="SECURE_PASSWORD" ]
{
  Thing topic rkLamp "RuangKit Lamp" {
    Channels:
      Type switch : power "Power" [ stateTopic="ruangkit/v1/gateways/CORE_ID/devices/DEVICE_ID/state", transformationPattern="JSONPATH:$.state.power", commandTopic="ruangkit/v1/gateways/CORE_ID/ha/DEVICE_ID/power/set", on="ON", off="OFF", retained=true, qos=1 ]
      Type dimmer : brightness "Brightness" [ stateTopic="ruangkit/v1/gateways/CORE_ID/ha/DEVICE_ID/light/state", transformationPattern="JSONPATH:$.brightness", commandTopic="ruangkit/v1/gateways/CORE_ID/ha/DEVICE_ID/light/set", min=0, max=255, retained=true, qos=1 ]
      Type string : availability "Availability" [ stateTopic="ruangkit/v1/gateways/CORE_ID/devices/DEVICE_ID/availability", retained=true ]
  }
}
```

For raw generic MQTT commands (not HA entity topics), publish to
`ruangkit/v1/gateways/CORE_ID/devices/DEVICE_ID/set` with a JSON body containing
`requestId`, `capability`, and `value`; subscribe to `.../ack` for status.
