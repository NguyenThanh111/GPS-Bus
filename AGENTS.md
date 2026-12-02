# GPS-Bus Workspace Rules & Conventions

This document defines workspace rules, Git workflow, and architecture conventions for `GPS-Bus`. All agents and contributors must follow these rules.

## 1. GitHub Project & Issue Sync

1. **GitHub Project #5 Sync:** Every tracked task corresponds to an Issue in `NguyenThanh111/GPS-Bus` linked to GitHub Project #5 (`https://github.com/users/NguyenThanh111/projects/5`).
   - When starting work on an issue, move its Project #5 `Status` to **`In progress`**.
   - When a PR implementing tracked issues is merged into `dev`, immediately update the corresponding items on Project #5 to **`Done`** and close completed issues.
2. **Branching Strategy:**
   - `main`: Production / Demo release branch (auto-deployed to Vercel Production). Never push directly to `main` during feature development.
   - `dev`: Integration branch. Always branch off `dev` using `feat/tXX-<short-slug>` (e.g., `feat/t03-sim-worker-physics`) and open Pull Requests targeting `dev`.

## 2. Tech Stack & Serverless Constraints (Vercel)

- **Framework:** Next.js 15 (App Router), React 19, TypeScript (`strict: true`).
- **Runtime:** Default **Node.js runtime** for all Next.js Route Handlers (`src/app/api/**/route.ts`). Never set `export const runtime = 'edge'`, and always export named HTTP verb handlers (`GET`, `POST`).
- **Map & Geospatial:** `maplibre-gl` with keyless OpenFreeMap vector tiles + `@turf/turf` (`along`, `bearing`, `distance`, `point`, `lineString`, `booleanPointInPolygon`).
- **Vercel Read-Only Filesystem Rule:** Never call `fs.writeFile` / `fs.writeFileSync` inside project directories at runtime. Road geometries for TP. Thủ Đức routes must be pre-baked in `src/data/thuduc-osrm-cache.json`, with runtime dynamic fallback cached in memory / `localStorage`.
- **Simulation Loop Placement:** Run the high-frequency simulation & 2-second ping scheduler inside a dedicated **Web Worker** (`src/engine/sim.worker.ts`) rather than an infinite `setInterval` inside a Vercel Serverless Function.
- **Anti-Pileup Telemetry Rule:** Every `POST /api/fbus/ping` forwarder must enforce `AbortSignal.timeout(3000)` and per-vehicle `inFlight` guards — never queue or retry timed-out telemetry pings.
- **Cross-Device `/embed` Sync:** Mirror lightweight fleet snapshots (`TTL = 60s`) to `@upstash/redis` when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured, falling back automatically to in-memory store + `BroadcastChannel("gps-bus-fleet")` in zero-config local dev.

## 3. Directory Organization (`src/`)

```text
src/
├── app/
│   ├── page.tsx                        # Main MultiGo-style Transit Map + Simulator Studio
│   ├── embed/page.tsx                  # Clean iframe-ready Live Map for fbus-shuttle-reservation
│   └── api/
│       ├── fbus/active-trips/route.ts  # BFF Proxy -> GET /api/telemetry/active-trips
│       ├── fbus/ping/route.ts          # BFF Proxy -> POST /api/telemetry/ping (3s timeout)
│       └── fleet/state/route.ts        # Upstash Redis / RAM fleet snapshot read-write
├── components/
│   ├── map/                            # MapCanvas, BusMarkerLayer, StopLayer, HotspotLayer, StopEtaPopup
│   ├── transit/                        # TransitSidebar, RouteListTab, RoutePlannerTab, RouteStopTimeline
│   ├── simulator/                      # SimulatorDock, SimulatedClockBar, VehicleControlCard, TelemetryLogPanel
│   ├── embed/                          # EmbedHudCard, PostMessageBridge
│   └── ui/                             # Shared primitives (Badge, Button, Switch, GlassPanel)
├── data/                               # Hardcoded Thu Duc stops, mock trips, hotspots, pre-baked OSRM GeoJSON
├── engine/                             # Pure physics, rush-hour rules, ETA calculator, Web Worker script
├── hooks/                              # useSimulationController, useFleetEmbedSync, useInterpolatedVehicles
├── lib/                                # Timezone helpers (Asia/Ho_Chi_Minh), OSRM client, Upstash client
└── types/                              # Shared TypeScript interfaces (telemetry.ts, transit.ts, simulator.ts)
```

## 4. Design System & Localization

- **Brand Alignment with F-BUS:**
  - Primary Accent: FPT Orange `#f37021` (hover `#dc5f14`)
  - Primary Ink: Navy `#0f172a`, Canvas: `#f8fafc`
  - Surfaces: Clean light MultiGo cards for passenger transit panels + Liquid Glass translucent dark/light dock for `Simulator Studio`, plus toggleable **Dark Radar** map style.
- **Timezone:** Always format and evaluate rush-hour windows in `Asia/Ho_Chi_Minh` (`UTC+7`).
- **Language:** All user-facing UI copy, badges, tooltips, and error messages must be in **Vietnamese**. Code identifiers, types, comments, and commit messages should be in **English**.
- **Pre-Completion Verification:** Run `npm run lint`, `npm test`, and `npm run build` before marking any implementation task complete.
