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
  1. **Dedicated Web Worker (`src/engine/sim.worker.ts`):** Owns the simulation clock, multi-vehicle Turf.js kinematics, rush-hour hotspot evaluation, and 2-second ping tick scheduler off the main UI thread (preventing UI jank and minimizing tab-switch drift).
  2. **Stateless Next.js Route Handlers (`src/app/api/fbus/*`, Node.js runtime):** Inject `X-Telemetry-Key` server-side and forward requests to F-BUS Spring Boot with `AbortSignal.timeout(3000)` — completely immune to CORS and Vercel function lifetime limits.
  3. **Pre-Baked OSRM Road Geometries (`src/data/thuduc-osrm-cache.json`):** Committed directly into Git so TP. Thủ Đức routes render with zero filesystem writes on Vercel and zero dependency on public `router.project-osrm.org` uptime during live grading.

### 2.2. Dual-Layer `/embed` Synchronization (`BroadcastChannel` + Upstash Redis)
- Same-browser demo tabs (`/` controlling fleet + `fbus` tab embedding `/embed`) sync in `0ms` over `BroadcastChannel("gps-bus-fleet")`.
- Cross-device viewers (e.g., instructor opening `/embed` on a separate laptop) poll `GET /api/fleet/state` every `2s`, backed by `@upstash/redis` (`TTL = 60s`) when Vercel env vars are present, with automatic fallback to process memory in zero-config local development.

### 2.3. Decoupling Time Scale (`1x/5x/10x`) from Reported `speedKmh`
- Advancing vehicle distance by $\Delta d = (\text{effectiveSpeedKmh} / 3600) \times \Delta t \times \text{timeScale}$ accelerates route traversal and the simulated `Asia/Ho_Chi_Minh` clock while keeping outbound `POST /api/telemetry/ping` `speedKmh` physically realistic (`~40 km/h` free-flow, `~8 km/h` congested) and keeping HTTP ping cadence fixed at **1 request / 2 real seconds / vehicle**.

---

## 3. Component Boundaries & Interfaces

1. **`src/engine/` (Pure Simulation Core — Zero DOM/React Dependencies):**
   - `rushHour.ts`: Evaluates `Asia/Ho_Chi_Minh` clock against `07:00–08:30` and `16:30–18:30` windows and checks point-in-circle proximity against `THUDUC_HOTSPOTS`.
   - `physics.ts`: Advances `progressKm`, computes `(lat, lng)` and `headingDeg` (`0..359`) via `@turf/turf`, manages `5s`/`10s` stop dwell, transitions `currentStopOrder`, depletes `fuelLevelPct`, and computes dynamic stop ETAs.
   - `sim.worker.ts`: Orchestrates 20Hz state ticks and 2s telemetry ping dispatches with per-vehicle `inFlight` guards.
2. **`src/app/api/` (Node.js BFF & State Mirror):**
   - `GET /api/fbus/active-trips`: Proxies upstream active trips with 5s timeout.
   - `POST /api/fbus/ping`: Proxies telemetry payload with 3s timeout (`AbortSignal.timeout(3000)`).
   - `GET | POST /api/fleet/state`: Reads/writes `FleetSnapshot` to Upstash Redis or local memory fallback.
3. **`src/components/map/` (60fps WebGL Map Layer):**
   - `MapCanvas`: MapLibre GL JS instance using keyless OpenFreeMap Positron/Liberty (Light) and Dark Matter (Dark Radar) styles.
   - `BusMarkerLayer`: Uses `requestAnimationFrame` linear/spherical interpolation between worker states so vehicles glide at 60fps with smooth heading rotation.
   - `StopLayer` & `StopEtaPopup`: Renders stop icons by `kind` and displays live incoming vehicles + congestion-adjusted ETAs.
   - `HotspotLayer`: Renders pulsing crimson GeoJSON circles over active TP. Thủ Đức congestion zones during rush hours.
4. **`src/components/transit/` & `src/components/simulator/`:**
   - `TransitSidebar`: MultiGo-inspired two-tab drawer (*Route Explorer* & *Smart Trip Planner* with deep link to F-BUS `/trips`).
   - `SimulatorDock`: Collapsible Liquid Glass control deck with simulated clock, quick rush-hour jump buttons (`07:15`, `17:30`), `1x/5x/10x` selector, `Mock ↔ Live` toggle, per-vehicle incident triggers, and live HTTP telemetry log.
5. **`src/app/embed/page.tsx`:**
   - Read-only chrome-free map filtered by optional `tripId` / `vehicleCode` query params, emitting `GPS_BUS_TELEMETRY_UPDATE` via `window.postMessage` to parent frames.

---

## 4. Error Handling & Resilience

- **Upstream Render Cold-Start / Timeout (`> 3s`):** `POST /api/fbus/ping` aborts cleanly at `3000ms`; `sim.worker.ts` clears `inFlightPing[vehicleCode]` without retrying stale coordinates and surfaces a non-blocking amber latency indicator in `SimulatorDock` while 60fps map animation continues uninterrupted.
- **Invalid / Missing `X-Telemetry-Key` (`401` / `403`):** Surfaced immediately in `SimulatorDock` status banner with a prompt to verify `.env.local` or runtime key override, automatically pausing outbound pings after 5 consecutive `401/403` responses until credentials are updated.
- **OSRM Public Endpoint Failure (`429` / `5xx`):** Pre-baked routes in `thuduc-osrm-cache.json` satisfy all default Thu Duc routes offline; unseen dynamic stop sequences fall back to smooth Catmull-Rom / straight-leg GeoJSON segments if OSRM times out (`2500ms`).
- **Missing Upstash Credentials:** Detected automatically at module init; `/api/fleet/state` degrades cleanly to an in-memory singleton map + `BroadcastChannel` without throwing runtime errors.

---

## 5. Verification & Testing Strategy

1. **Unit Tests (`vitest`):**
   - `physics.test.ts`: Verifies `timeScale` (`1x/5x/10x`) accelerates `progressKm` without inflating `speedKmh`, `headingDeg` stays in `[0, 359]`, `currentStopOrder` increments after `5s` intermediate dwell, `Auto-Loop` resets after `10s` terminal dwell, and `fuelLevelPct` respects `[0, 100]` bounds and `10%` / `100%` overrides.
   - `rushHour.test.ts`: Verifies `Asia/Ho_Chi_Minh` rush-hour boundaries (`07:00–08:30`, `16:30–18:30`), hotspot geofence entry/exit speed transitions (`~40 km/h` ↔ `~8 km/h`), and congestion-aware ETA inflation.
   - `pingScheduler.test.ts`: Verifies per-vehicle `inFlight` lock drops overlapping 2s ticks when upstream latency is `2500ms–3500ms` (zero retry pile-up).
2. **Build & Static Analysis Gate (CI):**
   - `npm run lint`, `npm test`, and `npm run build` executed on every push/PR to `dev` and `main`.
3. **End-to-End Demo Dry-Run Checklist:**
   - Verify `Mock Mode` → jump to `07:15` → confirm hotspot overlays appear and vehicles entering Suối Tiên / Ngã tư Thủ Đức automatically drop to `~8 km/h` → switch to `Live Mode` against `localhost:8080` / `onrender.com` → verify `200 OK` pings every `2s` → embed `/embed?vehicleCode=01` inside an `<iframe>` and confirm live `postMessage` payloads.
