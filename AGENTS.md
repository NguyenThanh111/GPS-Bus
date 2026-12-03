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

- **Framework & Tooling:** Next.js 15 (App Router), React 19, TypeScript (`strict: true`), dev server on port `3001` (`next dev -p 3001`), GitHub Actions CI on **Node `22`**.
- **Runtime:** Default **Node.js runtime** for all Next.js Route Handlers (`src/app/api/**/route.ts`). Never set `export const runtime = 'edge'`, and always export named HTTP verb handlers (`GET`, `POST`).
- **Map & Geospatial:** `maplibre-gl` with keyless OpenFreeMap styles **`positron`** (Light) and **`dark`** (Dark Radar — **NEVER** `dark-matter`, which returns `404`), mandatory `"text-font": ["Noto Sans Bold"]` on all symbol layers, custom layers restored on `style.load`, 64-vertex meter-accurate hotspot polygons, and `@turf/turf`. Never apply CSS `transform`/`transition-transform` to outer `maplibregl.Marker` nodes (rotate inner `<svg>`, keep `vehicleCode` pill horizontal); cancel `Follow Bus` only when `Boolean(e.originalEvent)` is true.
- **Vercel Read-Only Filesystem Rule:** Never call `fs.writeFile` / `fs.writeFileSync` inside project directories at runtime. All **7 TP. Thủ Đức routes** (3 Mock + 4 F-BUS direct 2-stop pairs across 7 stops including `LOC-KTXB` + alias dictionary) must be pre-baked in `src/data/thuduc-osrm-cache.json`, with runtime dynamic fallback cached in memory / `localStorage`.
- **Simulation Loop Placement:** Run the high-frequency simulation (`dtRealSec = Math.min(dt, 0.25)` from `performance.now()`, 1D Arc-Length Crossing stop detection, `float64` internal fuel, `0%` fuel halt rule) & 2-second ping scheduler inside a dedicated **Web Worker** (`src/engine/sim.worker.ts`) rather than an infinite `setInterval` inside a Vercel Serverless Function.
- **Anti-Pileup & Defensive BFF Rule:** Every `POST /api/fbus/ping` forwarder must enforce `AbortSignal.timeout(3000)`, SSRF `baseUrl` allowlist (`new URL()`, no userinfo), safe `204` empty-body parse, per-trip `inFlight[tripId]` guards (never queue or retry timed-out pings), and auto-pause after 5 consecutive `401/403` responses. `GET /api/fbus/active-trips` normalizes `id ?? tripId`, preserves all dynamic fields (`progressKm`, `status`, `remainingDwellSec`, `currentStopOrder`, `fuelLevelPct`, `manualTrafficJam`) for running `tripId`s on `30s` refresh, retains the current fleet on `5xx`/timeout, and guards `Mock ↔ Live` switches with `modeEpoch`.
- **Cross-Device `/embed` Sync & Iframe Safety:** `/embed` wraps `useSearchParams()` in `<Suspense>`, sets `CSP frame-ancestors`, encodes `encodeURIComponent(vehicleCode)`, and **always polls `GET /api/fleet/state` every `2s`** (required due to Chrome PSL partitioning on `*.vercel.app`). Mirror `FleetSnapshot` (`writerId` lease + `routes[]`, `TTL = 60s`, `45s` idle heartbeat) to `@upstash/redis` wrapped in `try/catch` (`1500ms` timeout) with automatic RAM + `BroadcastChannel("gps-bus-fleet")` fallback.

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
├── data/                               # 7 Thu Duc stops (incl. LOC-KTXB) + aliases, mock trips, hotspots, 7 pre-baked OSRM routes
├── engine/                             # Pure physics, rush-hour rules, ETA calculator, Web Worker script
├── hooks/                              # useSimulationController, useFleetEmbedSync, useInterpolatedVehicles
├── lib/                                # Timezone helpers (pure integer UTC+7), OSRM client, Upstash client
└── types/                              # Shared TypeScript interfaces (telemetry.ts, transit.ts, simulator.ts)
```

## 4. Design System, Simplicity & Localization

- **Design System (`DESIGN.md` — Mandatory):** Follow [`DESIGN.md`](DESIGN.md) as the single source of truth:
  - Single Brand Accent: FPT Orange `#f37021` (hover `#dc5f14`); Primary Ink: Navy `#0f172a` (**never `#000000`**); Canvas: `#f8fafc`; functional-only status hues (`#dc2626`, `#d97706`, `#16a34a`); no purple/neon glows.
  - Typography: Display `Plus Jakarta Sans`, Body `Public Sans`, Mono `JetBrains Mono` (`tabular-nums` mandatory on all telemetry/clock/ETA/speed/fuel numbers), MapLibre symbol `"Noto Sans Bold"`. **Ban `Inter` and all serif fonts.**
  - **0% Emojis in UI:** Use `lucide-react` or custom minimal SVGs only. Use `min-h-[100dvh]` (never `h-screen`), `>= 44px` tap targets, skeleton shimmers (no circular spinners), and dynamic `fitBounds` padding.
- **Minimal Simplicity Discipline:** Keep code, types, and abstractions minimal and direct — solve concrete requirements cleanly without speculative frameworks, unnecessary indirection, or decorative bloat.
- **Timezone:** Always format and evaluate rush-hour windows `[07:00, 08:30)` and `[16:30, 18:30)` via pure integer `UTC+7` (`Asia/Ho_Chi_Minh`) minute math independent of host `TZ=UTC`.
- **Language:** All user-facing UI copy, badges, tooltips, and error messages must be in **Vietnamese**. Code identifiers, types, comments, and commit messages should be in **English**.
- **Pre-Completion Verification:** Run `npm run lint`, `npm test`, and `npm run build` before marking any implementation task complete.
