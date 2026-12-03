# System Design Specification: GPS-Bus (MultiGo Transit Map & F-BUS Telemetry Simulator)

- **Date:** 2026-12-02
- **Repository:** `https://github.com/NguyenThanh111/GPS-Bus.git`
- **Integrated Upstream System:** `fbus-shuttle-reservation` (`https://fbus-shuttle-reservation.onrender.com` / `https://fbus-shuttle-reservation.vercel.app`)
- **Target Deployment Platform:** Vercel (Next.js 15 App Router on Node.js Fluid Compute)

---

## 1. Context & Problem Statement

The **F-BUS Shuttle Reservation** platform handles student pass purchases, atomic seat reservations, waitlists, and QR boarding across TP. Thủ Đức pickup points and FPTU Campus, intentionally delegating interactive map visualization and real-time GPS vehicle simulation to an independent companion system: **`GPS-Bus`**.

`GPS-Bus` must simultaneously satisfy two product surfaces within a single cohesive web application deployable to Vercel:
1. **Passenger-Facing MultiGo-Grade Transit Map (`/` & `/embed`):** Smooth 60fps vector map of TP. Thủ Đức routes, road-snapped polylines, typed stop markers (`PICKUP_POINT`, `METRO_STATION`, `CAMPUS`), real-time incoming bus ETAs per stop, multimodal stop-to-stop route lookup, and an iframe-embeddable clean live map (`/embed`) consumable by `fbus-shuttle-reservation`.
2. **Instructor-Demoable Fleet Telemetry Simulator (`Simulator Studio`):** Concurrent multi-vehicle movement (`"01"`, `"02"`, `"03"`...), `1x / 5x / 10x` time-warp decoupled from reported vehicle speed, **automatic rush-hour congestion at real TP. Thủ Đức traffic hotspots**, manual per-vehicle incident injection (*Traffic Jam 8 km/h*, *Low Fuel 10%*), and strict Server-to-Server integration with F-BUS via `GET /api/telemetry/active-trips` (30s) and `POST /api/telemetry/ping` (2s, 3s timeout, zero pile-up).

---

## 2. Key Architectural Decisions

### 2.1. Web Worker Simulation Loop + Stateless Next.js BFF Proxy (Vercel-Safe)
- **Why not a pure browser SPA?** `fbus-shuttle-reservation`'s `SecurityConfig.java` restricts CORS to its own frontend origin (`localhost:3000` / Vercel prod), so browser-direct `fetch` calls with `X-Telemetry-Key` fail CORS preflight and expose secret credentials in DevTools.
- **Why not an in-memory Node.js `setInterval` singleton on Vercel?** Vercel Functions scale to zero, cap Hobby request durations at `300s`, run on a read-only project filesystem (`EROFS` on runtime writes), and may route concurrent requests across distinct container instances.
- **Chosen Architecture:**
  1. **Dedicated Web Worker (`src/engine/sim.worker.ts`):** Owns the simulation clock (`dtRealSec = Math.min(dt, 0.25)` from `performance.now()`), multi-vehicle Turf.js kinematics, rush-hour hotspot evaluation, and 2-second ping tick scheduler off the main UI thread (preventing UI jank and minimizing tab-switch drift).
  2. **Stateless Next.js Route Handlers (`src/app/api/fbus/*`, Node.js runtime):** Inject `X-Telemetry-Key` server-side, enforce an SSRF `baseUrl` allowlist on runtime overrides, normalize upstream responses defensively (`id ?? tripId`, safe `204` empty-body parse), and forward telemetry pings to F-BUS Spring Boot with `AbortSignal.timeout(3000)` — completely immune to CORS and Vercel function lifetime limits.
  3. **Pre-Baked OSRM Road Geometries (`src/data/thuduc-osrm-cache.json`):** Committed directly into Git with **7 pre-baked routes** (3 Mock multi-stop routes + 4 F-BUS direct 2-stop pairs to FPTU Campus) covering all 7 canonical stops (including `LOC-KTXB` at `10.8821, 106.7826`) plus a station alias dictionary, with zero filesystem writes on Vercel and zero dependency on public `router.project-osrm.org` uptime during live grading.

### 2.2. Dual-Layer `/embed` Synchronization (`GET /api/fleet/state` + `BroadcastChannel` + Upstash Redis)
- `/embed` **always polls `GET /api/fleet/state` every `2s`** — mandatory because Chrome PSL Storage/BroadcastChannel Partitioning isolates cross-site `<iframe>` contexts on `*.vercel.app`.
- `BroadcastChannel("gps-bus-fleet")` acts as an instant `0ms` bonus channel when `/` and `/embed` share the same top-level origin.
- `POST / GET /api/fleet/state` mirrors `FleetSnapshot` (including `writerId` lease and `routes[]`) to `@upstash/redis` (`TTL = 60s`), wrapping every Upstash call in `try/catch` with a `1500ms` timeout and automatic RAM fallback, plus a `45s` idle heartbeat so leases never expire while parked. Writes are accepted when no active lease exists, the lease expired (`> 60s`), `writerId` matches, or explicit takeover is requested; competing active writers receive `409`.

### 2.3. Decoupling Time Scale (`1x/5x/10x`) from Reported `speedKmh`
- Advancing vehicle distance by $\Delta d = (\text{effectiveSpeedKmh} / 3600) \times \min(\Delta t, 0.25) \times \text{timeScale}$ accelerates route traversal and the simulated `Asia/Ho_Chi_Minh` clock while keeping outbound `POST /api/telemetry/ping` `speedKmh` physically realistic (`~40 km/h` free-flow, `~8 km/h` congested) and keeping HTTP ping cadence fixed at **1 request / 2 real seconds / vehicle** (keyed by `inFlight[tripId]`).
- Rush-hour windows `[07:00, 08:30)` and `[16:30, 18:30)` are evaluated via pure integer `UTC+7` minute math independent of host `TZ=UTC`.

---

## 3. Component Boundaries & Interfaces

1. **`src/engine/` (Pure Simulation Core — Zero DOM/React Dependencies, Minimal Simplicity):**
   - `rushHour.ts`: Evaluates pure integer `UTC+7` minute-of-day against half-open `[07:00, 08:30)` and `[16:30, 18:30)` windows and checks point-in-circle proximity against `THUDUC_HOTSPOTS`.
   - `physics.ts`:
     - Computes `stop.distanceFromStartKm` and `totalDistanceKm` via cumulative Haversine along `routeLineString.coordinates` (`0.00m` drift).
     - Applies immediate step target speed by priority (`0` → `manualTrafficJam: 8.0` → `hotspot` → `avgSpeedKmh`).
     - Detects stop arrival via **1D Arc-Length Crossing** (`prevProgressKm < stop.distanceFromStartKm && nextProgressKm >= stop.distanceFromStartKm`) instead of 2D radius, managing `5s` intermediate / `10s` terminal dwell and `nextStopName`.
     - Computes `headingDeg` with `15m` look-ahead and `15m` **look-behind** near the terminal stop, normalized via `((Math.round(bearing) % 360) + 360) % 360`.
     - Tracks internal `fuelLevelPct` in `float64` using `trip.fuelCostPerKm` (default `0.8`), rounding at outbound ping/UI boundary via `fuel <= 0 ? 0 : Math.max(0.1, Number(fuel.toFixed(1)))`. At `0%` fuel, keeps the vehicle halted (`speedKmh = 0`) with red label `"Hết xăng (0%)"` + 1-click `"Đổ đầy 100%"` even if `Auto-Loop = ON` (including upon reaching the terminal stop); clicking `"Chạy lại từ đầu"` restores default trip fuel.
     - Exposes `remainingDwellSec` on `VehicleSimState` and computes congestion-aware stop ETAs including **`+remainingDwellSec`** when `status === "DWELLING"`.
   - `sim.worker.ts`: Orchestrates 20Hz state ticks (`dtRealSec = Math.min(dt, 0.25)` from `performance.now()`), `30s` `active-trips` reconciliation (preserving `progressKm`, `status`, `remainingDwellSec`, `currentStopOrder`, `fuelLevelPct`, `manualTrafficJam` for running `tripId`s; guarding `Mock ↔ Live` with `modeEpoch`), and 2s telemetry ping dispatches with per-trip `inFlight[tripId]` guards.
2. **`src/app/api/` (Node.js BFF & State Mirror):**
   - `GET /api/fbus/active-trips`: Proxies upstream active trips (`5s` timeout, SSRF `baseUrl` allowlist, `id ?? tripId` normalizer).
   - `POST /api/fbus/ping`: Proxies telemetry payload (`AbortSignal.timeout(3000)`, SSRF `baseUrl` allowlist, `204` empty-body safe parse). *F-BUS Java DTO note:* `speedKmh`, `fuelLevelPct`, and `headingDeg` legitimately reach `0` (`@PositiveOrZero`, not `@Positive`).
   - `GET | POST /api/fleet/state`: Reads/writes `FleetSnapshot` (`writerId`, `routes[]`, `vehicles[]`) to Upstash Redis (`try/catch` + `1500ms` timeout) with local RAM fallback and `Cache-Control: no-store`.
3. **`src/components/map/` (60fps WebGL Map Layer):**
   - `MapCanvas`: MapLibre GL JS instance using keyless OpenFreeMap **`positron`** (Light) and **`dark`** (Dark Radar — **NOT** `dark-matter`, which returns `404`), mandatory `"text-font": ["Noto Sans Bold"]` on all symbol layers, custom layer restoration inside `style.load`, and panel-aware dynamic `fitBounds` padding.
   - `BusMarkerLayer`: Uses `requestAnimationFrame` interpolation with shortest-angle heading lerp and instant 1-frame snap on Auto-Loop reset (`nextProgressKm < prevProgressKm`). Never applies CSS `transform`/`transition-transform` to the outer `maplibregl.Marker` DOM node; rotates only the inner bus `<svg>` while keeping the `vehicleCode` pill strictly horizontal. Cancels `Follow Bus` only when `Boolean(e.originalEvent)` is true.
   - `StopLayer` & `StopEtaPopup`: Renders typed stop icons (`PICKUP_POINT`, `METRO_STATION`, `CAMPUS`) and opens a single unified `StopEtaPopup` on click displaying incoming vehicles, congestion-aware ETAs, and `[Đi từ đây]` / `[Đến đây]` trip-planner buttons.
   - `HotspotLayer`: Renders 64-vertex meter-accurate GeoJSON polygons (`turf.circle(..., { steps: 64, units: "meters" })`) over active TP. Thủ Đức congestion zones during rush hours.
4. **`src/components/transit/` & `src/components/simulator/` (Conforming to `DESIGN.md`):**
   - Visual craft strictly follows `DESIGN.md` (`Plus Jakarta Sans` + `Public Sans` + `JetBrains Mono` with `tabular-nums`, 0% emojis, no `Inter`, no `#000000`, `min-h-[100dvh]`, skeleton shimmers, `>= 44px` tap targets) and minimal simplicity (no speculative abstractions).
   - `TransitSidebar`: MultiGo-inspired two-tab drawer (*Route Explorer* & *Smart Trip Planner* wired directly to `StopEtaPopup`'s `[Đi từ đây]` / `[Đến đây]` buttons and deep-linking to F-BUS `/trips`).
   - `SimulatorDock`: Collapsible Liquid Glass control deck with simulated clock, quick rush-hour jump buttons (`07:15`, `17:30`), `1x/5x/10x` selector, `Mock ↔ Live` toggle (`modeEpoch` guarded), per-vehicle incident triggers (including `"Hết xăng (0%)"` + 1-click `"Đổ đầy 100%"`), and live HTTP telemetry log.
5. **`src/app/embed/page.tsx`:**
   - Read-only chrome-free map wrapping `useSearchParams()` inside `<Suspense>`, protected with `Content-Security-Policy: frame-ancestors`, encoding query values via `encodeURIComponent(vehicleCode)`, polling `GET /api/fleet/state` every `2s`, and emitting `GPS_BUS_TELEMETRY_UPDATE` via `window.postMessage` to parent frames.

---

## 4. Error Handling & Resilience

- **Upstream Render Cold-Start / Timeout (`> 3s`):** `POST /api/fbus/ping` aborts cleanly at `3000ms`; `sim.worker.ts` clears `inFlight[tripId]` without retrying stale coordinates and surfaces a non-blocking amber latency indicator in `SimulatorDock` while 60fps map animation continues uninterrupted.
- **Transient `active-trips` Failures (`5xx` / Timeout):** Retain the current running fleet untouched (never wipe active vehicles on transient upstream errors) and surface a non-blocking status badge.
- **Invalid / Missing `X-Telemetry-Key` (`401` / `403`):** Surfaced immediately in `SimulatorDock` status banner with a prompt to verify `.env.local` or runtime key override, automatically pausing outbound pings after 5 consecutive `401/403` responses until credentials are updated.
- **SSRF Protection on Runtime `baseUrl` Override:** Server Route Handlers parse overrides via `new URL()`, reject embedded userinfo (`@`), and allow only `http:`/`https:` with exact hostname `localhost`/`127.0.0.1` or `https:` with hostname suffix `.onrender.com`/`.vercel.app` (returning HTTP `400` otherwise).
- **OSRM Public Endpoint Failure (`429` / `5xx`):** 7 pre-baked routes in `thuduc-osrm-cache.json` satisfy all Mock and F-BUS Thu Duc pairs offline; unseen dynamic stop sequences fall back to smooth Catmull-Rom / straight-leg GeoJSON segments if OSRM times out (`2500ms`).
- **Missing or Degraded Upstash Redis:** Every Upstash call is wrapped in `try/catch` with a `1500ms` timeout; missing credentials or transient Upstash errors degrade cleanly to an in-memory singleton map + `BroadcastChannel` without throwing runtime errors.

---

## 5. Verification & Testing Strategy

1. **Unit Tests (`vitest`):**
   - `physics.test.ts`: Verifies `dtRealSec <= 0.25`, `timeScale` (`1x/5x/10x`) accelerates `progressKm` without inflating `speedKmh`, 1D arc-length crossing stop detection with `0.00m` Haversine drift, `headingDeg` look-behind `15m` near terminal stop and `((Math.round(b) % 360) + 360) % 360`, `currentStopOrder` & `nextStopName`, `+remainingDwellSec` in ETA, `float64` fuel accuracy, `0%` fuel halt rule (even when `Auto-Loop = ON`) + default fuel restore on reset, and `Auto-Loop` instant-snap detection (`nextProgressKm < prevProgressKm`).
   - `rushHour.test.ts`: Verifies pure integer `UTC+7` rush-hour boundaries (`[07:00, 08:30)`, `[16:30, 18:30)`) under `TZ=UTC`, hotspot geofence entry/exit immediate step speed transitions (`~40 km/h` ↔ `~8 km/h`), and congestion-aware ETA inflation.
   - `pingScheduler.test.ts`: Verifies per-trip `inFlight[tripId]` lock drops overlapping 2s ticks when upstream latency is `2500ms–3500ms`, pauses after 5 consecutive `401/403` responses, preserves dynamic fields during `30s` refresh, and discards stale `modeEpoch` results.
2. **Build & Static Analysis Gate (CI — Node `22`):**
   - `npm run lint`, `npm test`, and `npm run build` executed on GitHub Actions (**Node 22**) on every push/PR to `dev` and `main` (dev server runs on port `3001`: `next dev -p 3001`).
3. **End-to-End Demo Dry-Run Checklist:**
   - Verify `Mock Mode` → jump to `07:15` → confirm 64-vertex hotspot overlays appear and vehicles entering Suối Tiên / Ngã tư Thủ Đức immediately drop to `~8 km/h` → drain/test `0%` fuel halt (`"Hết xăng (0%)"` + `"Đổ đầy 100%"`) → switch to `Live Mode` against `localhost:8080` / `onrender.com` → verify `200 OK` pings every `2s` → embed `/embed?vehicleCode=01` inside an `<iframe>` and confirm `2s` polling sync + live `postMessage` payloads.
