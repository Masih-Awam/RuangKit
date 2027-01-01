# Tuya manual-only Cloud policy and portable Local IR library

## Manual-only Tuya Cloud requests (#18)

Tuya Cloud is manual-refresh-only by default: the Core performs **zero** vendor
API requests at idle, startup, restart, token expiry, state/diagnostic reads,
WebSocket/MQTT/Home Assistant refresh, or page mount. Only explicit admin
actions admit vendor HTTP calls:

- `POST /api/v1/tuya/cloud/refresh` (`tuya cloud refresh <canonicalDeviceId>`)
  performs one status refresh for an explicitly bound Cloud canonical device.
- `POST /api/v1/tuya/cloud/sync` (`tuya cloud sync [--refresh-specs]`) performs
  explicit inventory synchronization from the configured inventory endpoint,
  with no implicit per-device status calls and no error-driven endpoint
  probing/fallback. Valid cached specifications are reused; remaining
  specification requests are admitted one at a time through the same durable
  policy gate and disclosed in `specificationCalls`
  (`planned`/`executed`/`cached`/`notSent`). Empty inventory status stays
  cached/unknown and never manufactures a fresh observed timestamp.
- `POST /api/v1/tuya/cloud/verify` (`tuya cloud verify`) performs explicit
  credential verification; a still-valid cached token avoids another call.
- Canonical device commands and the explicit raw Cloud command route send only
  the requested command; they never trigger a hidden post-command status fetch.
- `GET /api/v1/tuya/cloud/status`, `/devices`, `/diagnostics`, `/usage` and the
  cached CLI commands are local reads only.

Saving configuration is offline and invalidates the shared client/token cache
and old-revision pending Cloud commands/evidence atomically. A valid access
token is cached in protected Core memory until expiry minus a safety margin and
reused lazily. Identical concurrent manual refresh actions are single-flight;
repeated manual refresh attempts use a persisted cooldown (default 5 seconds,
configurable with `refreshCooldownSeconds` in configure or stored config).
Full sync is single-active per Core/account/revision; refresh and verification
single-flight keys include the configuration revision.

Request accounting is a **Core-local estimate**, never official Tuya billing
usage: attempts/failures/blocked/coalesced counts by category (auth,
inventory, status, specification, command) are persisted per config identity
per UTC day/month and survive restart. An optional local daily cap can be set
with `localDailyBudget` in Cloud configure (or `CORE_TUYA_CLOUD_DAILY_BUDGET`,
counted across auth/API/failures, zero disables). Admission reserves and
durably records the attempt before network I/O; an unreadable or unwritable
local budget/policy state fails closed with no vendor request. HTTP 429
respects a verified numeric `Retry-After` as a not-before gate for the same
account identity across config saves, restart and `force`; it is never bypassed
by force. Quota/subscription/permission signals set a local repeated-click
guard for the same account; only an explicit verified `force` action clears
that exhaustion guard (never the Retry-After not-before time). No
scheduler/retry loop exists. Refresh failure preserves cached data and
observation timestamps; stale cache is not device offline.

## Portable Local IR library (#17)

The versioned UTF-8 JSON format is:

```json
{
  "format": "ruangkit-ir-library",
  "schemaVersion": 1,
  "exportedAt": "2026-12-31T00:00:00.000Z",
  "remotes": [{
    "name": "AC Rumah",
    "commands": [{
      "commandName": "Power",
      "profile": "wifi_system_dp201_202_v1",
      "encodingFormat": "wifi_system_dp_base64_v1",
      "rawCode": "<stored normalized base64 payload>",
      "head": "optional stored head"
    }]
  }]
}
```

`rawCode` is the exact stored payload (base64 is encoding, not encryption).
Exports contain no credentials, IP/native IDs, journal or unrelated database
data. Supported entries are limited to the verified Local IR profile/encoding;
unknown versions/profiles/encodings, malformed/duplicate-key JSON, duplicate
names, excessive size/counts and invalid payloads fail closed before writes.

REST (administrator-only for export/import/preview):

- `POST /api/v1/tuya/local/ir/export` returns an admin attachment
  (`Cache-Control: no-store`) and accepts optional `remotes` / `commands`
  selection arrays. Explicit empty arrays are rejected; every selected name
  must exist. The serialized export is validated with the same strict parser
  and 256 KiB bounds as import before any success response; an oversized
  selection returns typed `TUYA_IR_EXPORT_TOO_LARGE` (413) with selective-export
  guidance instead of an unrestorable backup.
- `POST /api/v1/tuya/local/ir/import` accepts the strict library document or
  `{deviceId, libraryBase64, dryRun, onConflict}`. `onConflict` is `reject`
  (default), `skip` or `overwrite`; `reject` fails if any remote or command
  conflicts, `skip` adds missing commands while preserving existing entries,
  and `overwrite` updates existing commands while preserving stable IDs. Imports are transactional, preserve stable
  existing remote/code/action IDs on overwrite, project canonical actions after
  commit, and emit events only after commit.
- `POST /api/v1/tuya/local/ir/import/preview` is metadata-only dry-run with no
  writes, events, IR transmission or vendor calls.

CLI (file I/O is local; raw data never appears in normal stdout/stderr or
arguments; output files are created atomically with 0600 permissions where
supported, and an existing file is not overwritten without `--force`):

```text
ruangkit-core tuya local ir export <canonicalDeviceId> --output <file|-> [--remote NAME] [--command NAME] [--force]
ruangkit-core tuya local ir import <canonicalDeviceId> --input <file|-> [--dry-run] [--on-conflict reject|skip|overwrite]
```

File size is bounded at 256 KiB; decoding/validation is bounded by depth,
remote/command counts, per-code decoded size and total decoded bytes. Every
successful export passes the identical import validator and is restorable into
a fresh compatible target. CLI export creates private (0600) temporary files,
fails/cleans on permission or write errors, and persists with atomic
no-clobber behavior unless `--force` is explicit. Ordinary IR metadata,
canonical state, events, HA/MQTT discovery, logs and diagnostics remain
metadata-only. Compatibility is limited to the explicitly verified Local Wi-Fi
system-DP201/202 profile; no live hardware proof is implied.

## Web/server command metadata reconciliation (I1)

The Node server records Core command submission receipts without synthesizing
`accepted` for a missing or malformed receipt. Pending Tuya command metadata is
reconciled only by reading the known command ID from the owned Core's local
command journal (`GET /api/v1/commands/{id}`) via bounded local follow-ups and
explicit state syncs; reconciliation updates pending/terminal metadata without
changing observed device state or issuing vendor HTTP calls. Unknown outcomes
stay terminal without replay.
