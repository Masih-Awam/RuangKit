# Web performance audit — loading, lazy panels and pagination

Baseline: `dev` at `1fa90d9426f51f756ff9ab7a195c5e15669f43e1` (issue #21).
All measurements were produced locally with production builds and deterministic fixtures/scripts; no browser automation, E2E or screenshots were used.

## Audit summary

- **Transport/data loading:** the authoritative WebSocket snapshot remains unchanged. Pagination is client-side over existing bounded state; it reduces rendered DOM, not network snapshot bytes. No polling, vendor API calls, new storage, or WebSocket redesign was added.
- **Retention/query contracts reviewed:** workspace caps activity logs at 60, core logs at 160, MQTT events at 40, LAN discovery at 256, members at 1000, devices at 5000, scenes at 200 and automations at 500. The Core SQLite inspector endpoint is authenticated, owner-scoped, bounded (`limit` 1–100, default 25, no offset/cursor), so the UI now labels its result as a **bounded preview** with the table's reported total instead of implying full coverage.
- **Manual-only integrations:** Tuya Cloud remains explicit manual sync/refresh only. Pagination/search/lazy imports introduce no effects or fetches; tests assert no implicit `fetch` calls.
- **Dashboard/charts:** dashboard cards remain a spatial layout and are never paginated; energy series/timeline points are never paginated.

## Loading semantics

- Shared `Skeleton` primitive and shape placeholders (`DashboardSkeleton`, `DeviceCardsSkeleton`, `TableListSkeleton`, `FormSkeleton`, `ChartSkeleton`, `ModalSkeleton`, `AuthBootSkeleton`) use semantic theme tokens, `aria-hidden` decorative shapes inside `role="status"`/`aria-busy` wrappers, and reduced-motion CSS.
- Initial session restore shows an auth boot skeleton instead of flashing the sign-in form; route chunk loading uses shape-matched route skeletons while the shell/nav stays mounted; modal chunks use cancellable modal loading dialogs (`role="dialog"`, `aria-modal`, real close button, Escape/backdrop dismissal, focus trap/restoration, and pointer-blocking backdrop, including nested IR/card settings modals).
- Lazy chunk error recovery uses `Reload page` (because `React.lazy` caches rejected import promises) plus real close/back actions rather than boundary-only retry: `LazyModal` dialogs and nested IR/card settings modals use scoped dismissible error dialogs, route errors offer `Reload page` alongside working shell navigation, and hardware console/DB pane failures offer `Reload page` and `Back to Core logs` inside the pane.
- Actual pending requests (installer manifest, DB preview, IR codes, console/DB panes) use skeletons/status text only while data is absent; existing live data is kept visible during refresh. Empty/offline/error states are not replaced with skeletons.

## Lazy loading and bundle deltas

Lazy modules added: `TuyaIrModal` (only on Local IR open), `DashboardCardSettingsModal` (only on card settings open), and `HardwareCoreConsolePane` / `HardwareCoreDbPane` (only when their Core pane is selected). Route-level lazy loading remains intact.

Production bundle snapshot (raw / gzip bytes):

| Asset | Before | After | Change |
| --- | ---: | ---: | --- |
| Entry `index-*.js` | 316,305 / 98,453 | 326,366 / 100,328 | +10,061 / +1,875 (shared skeleton/pagination/boundaries) |
| `DashboardView-*.js` | 120,313 / 31,918 | 110,289 / 29,751 | −10,024 / −2,167 (settings modal split out) |
| `DashboardCardSettingsModal-*.js` | in Dashboard chunk | 10,689 / 3,455 | loaded only on explicit open |
| `DevicesView-*.js` | 30,482 / 8,932 | 12,474 / 4,541 | −18,008 / −4,391 (IR modal split out) |
| `TuyaIrModal-*.js` | in Devices chunk | 20,124 / 5,904 | loaded only on explicit Local IR open |
| `HardwareHubView-*.js` | 22,301 / 5,812 | 20,460 / 5,596 | −1,841 / −216 |
| `HardwareCoreConsolePane-*.js` | in Hardware chunk | 2,661 / 1,257 | loaded only on Console pane selection |
| `HardwareCoreDbPane-*.js` | in Hardware chunk | 2,524 / 1,177 | loaded only on DB pane selection |
| Total JS assets | 618,262 / 186,375 | 641,748 / 195,897 | split chunks + shared loading/pagination code |
| CSS | 59,739 / 11,243 | 61,267 / 11,506 | +1,528 / +263 (skeleton shimmer/reduced motion) |

## Render / DOM measurements (fixture with 60 devices, 60 logs, 100 packets, 100 core logs, 50 scenes, 60 rules, 40 members, 20 cores, 50 MCUs, 100 discovered LAN devices, 30 rooms, 40 groups)

| Surface | Before | After |
| --- | ---: | ---: |
| Devices cards / DOM nodes / markup bytes | 60 / 2,218 / 221,012 | 12 / 673 / 70,496 |
| Activity rendered rows (page size 8) | 8 / 216 | 8 / 220 (existing pagination reused; cache note added) |
| Hardware MQTT stream rows / nodes | 100 / 762 | 25 / 254 |
| Hardware Core log rows / nodes | 100 / 1,073 | 25 / 340 |
| Hardware MCU cards | 50 | 20 |
| Automations scenes / rules / DOM nodes | 50 / 60 / 1,948 | 8 / 6 / 296 |
| Room manager rooms / groups / device picker / nodes | 30 / 40 / 60 / 721 | 8 / 8 / 24 / 192 |
| Profile member rows / core rows / DOM nodes | 39 / 20 / 1,474 | 7 / 6 / 443 |
| Tuya LAN discovery rows / nodes | 100 / 322 | 32 / 120 |

Serialized WebSocket snapshot fixture sizes were unchanged before/after (**7,726 bytes** representative, **181,612 bytes** scaled fixture), as expected for client-only pagination. DB preview label and bounded query reuse keep network behavior unchanged.

## Pagination behavior

- Shared `usePagination`/`Pagination` control with clamping on shrink/deletion, filter/room/search/page-size resets, page-size selection, total/range summary, accessible labels, and automatic hiding when unnecessary.
- Devices: filters/search applied before pagination (12 / 24 / 48); groups keep full membership semantics.
- Activity: existing 8 / 15 behavior reused; CSV export still covers all filtered cached records, with retained-cache labeling.
- Hardware: packets and Core logs 25 / 50 / 100 with active Core/module filters and live prepend updates preserving the current page; MCU nodes searchable and paginated (20 / 50 / 100); DB preview labeled bounded.
- Automations: independent scene (8/16/32) and rule (6/12/24) pagination; searchable bounded device selectors (32 rendered choices, selected IDs preserved).
- Profile: independent member (8/16/32) and Core (6/12/24) pagination.
- Rooms/groups: independent 8/16/32 pagination with searchable bounded device picker (24 visible); catalog picker bounded to 48 searchable results; LAN discovery bounded to 32 searchable results.
