# Design System: GPS-Bus (MultiGo Transit Map & F-BUS Telemetry Studio)

> Single source of truth for visual craft, typography, color calibration, component behavior, 60fps map motion, and anti-patterns in `GPS-Bus`. Every UI component on `/` and `/embed` must adhere to this document alongside the minimal-simplicity discipline (no decorative bloat, no speculative chrome).

---

## 1. Visual Theme & Atmosphere

- **Design Philosophy:** **MultiGo Transit Clarity meets Liquid Glass Operator Dock.** The passenger layer is crisp, bright, high-legibility daylight cartography aligned with F-BUS (`#f37021`), while the collapsible `Simulator Studio` dock floats as a precision translucent instrument deck. An optional **Dark Radar** mode shifts the map and surfaces into deep slate night-ops telemetry without losing visual hierarchy.
- **Taste Spectrum Calibration:**
  - **Density (`7 / 10` — Daily App Balanced leaning functional cockpit):** Compact scannable transit timelines and vehicle telemetry rows separated by `1px` dividers and deliberate breathing room.
  - **Variance (`6 / 10` — Offset Asymmetric):** Full-bleed vector map canvas anchored by an asymmetric left `TransitSidebar`, slim top clock bar, and bottom-right collapsible `SimulatorDock`. Never centered hero cards or symmetrical 3-card grids.
  - **Motion (`6 / 10` — Fluid CSS + 60fps Canvas Kinematics):** Weighty spring-curve panel transitions combined with continuous `requestAnimationFrame` vehicle gliding and restrained signal micro-pulses.

---

## 2. Color Palette & Roles

Strictly **one brand accent** (`FPT Orange`). All chromatic status hues are **functional-only** and never used for decorative gradients or glows. Pure black (`#000000`) and purple/cyan AI neon accents are strictly banned.

### Neutral Surfaces & Ink (Light Mode Default)
- **Canvas Slate** (`#f8fafc`) — Primary viewport background, muted container fill, skeleton base.
- **Pure Surface** (`#ffffff`) — Elevated transit cards, `TransitSidebar` panel, `StopEtaPopup`, light `EmbedHudCard`.
- **Navy Ink** (`#0f172a`) — Primary headings, route codes, primary labels, active icon strokes (replaces `#000000`).
- **Muted Slate** (`#475569`) — Secondary body text, stop addresses, route descriptions.
- **Caption Slate** (`#64748b`) — Metadata labels, inactive tabs, axis/unit suffixes (`km/h`, `phút`).
- **Whisper Border** (`rgba(15, 23, 42, 0.08)`) — `1px` structural dividers, input borders, subtle card outlines.

### Dark Radar & Liquid Glass Surfaces
- **Radar Abyss** (`#0b1120`) — Dark Radar mode background surface (never `#000000`).
- **Liquid Glass Dock** (`rgba(15, 23, 42, 0.84)` with `backdrop-filter: blur(16px)` in dark/operator dock; `rgba(255, 255, 255, 0.86)` with `backdrop-filter: blur(16px)` in light floating pills) — Translucent floating surfaces over the map canvas.
- **Glass Whisper Border** (`rgba(248, 250, 252, 0.12)`) — `1px` hairline edge on dark glass panels.
- **Snow Ink** (`#f8fafc`) / **Silver Slate** (`#94a3b8`) — Primary and secondary text inside dark glass surfaces.

### Single Brand Accent
- **FPT Orange** (`#f37021`) — Primary CTA fill, selected route polyline highlight, active tab indicator, keyboard focus ring.
- **FPT Orange Hover** (`#dc5f14`) — Hover/pressed state for primary CTAs and interactive orange badges.
- **FPT Orange Tint** (`rgba(243, 112, 33, 0.12)`) — Subtle active row background and selected stop ring.

### Functional-Only Status Indicators
- **Congestion / Critical Red** (`#dc2626`, soft tint `rgba(220, 38, 38, 0.12)`) — Active rush-hour hotspot zones, manual traffic jam state (`8 km/h`), low fuel (`<= 15%`), `"Hết xăng (0%)"` halt badge, `401/403` auth errors.
- **Latency / Warning Amber** (`#d97706`, soft tint `rgba(217, 119, 6, 0.12)`) — Upstream ping latency/timeout (`> 3s`), `PAUSED` vehicle badge, degraded fallback notice.
- **Live Signal Green** (`#16a34a`, soft tint `rgba(22, 163, 74, 0.12)`) — Connected `LIVE` mode pill, `200 OK` telemetry ping row, `RUNNING` free-flow vehicle status.

---

## 3. Typography Rules

- **Display / Headings:** **`Plus Jakarta Sans`** (weights `600`, `700`, `800`) — Track-tight (`-0.02em`), controlled `clamp()` scale (`1.125rem`–`1.375rem` for panel headers; `0.9375rem`–`1rem` for section titles). Hierarchy is driven by weight and ink contrast, never oversized display banners.
- **Body / Interface Copy:** **`Public Sans`** (weights `400`, `500`, `600`) — Crisp Vietnamese diacritics, relaxed line height (`1.5`), minimum body size `14px` (`0.875rem`), max `65ch` measure on explanatory/empty copy.
- **Monospace / Telemetry Readouts:** **`JetBrains Mono`** (weights `500`, `600`) — **Mandatory `font-variant-numeric: tabular-nums` (`tabular-nums`)** on every numeric readout so live updates never jitter horizontally:
  - Simulated clock (`07:18:04`), time scale (`1x`, `5x`, `10x`)
  - Speed (`41.2 km/h`), fuel (`88.5%`), heading (`270°`), coordinates (`10.8411, 106.8099`)
  - Stop ETA (`~4 phút`), distance remaining (`1.4 km` / `320 m`), ping latency (`142 ms`), `vehicleCode` (`01`, `02`, `03`)
- **MapLibre Vector Symbol Layers:** Every MapLibre `symbol` layer MUST explicitly declare `"text-font": ["Noto Sans Bold"]` to match OpenFreeMap glyph PBFs cleanly without missing-font runtime errors.
- **Language Rule:** 100% of user-facing labels, statuses, tooltips, popups, and error states are in natural **Vietnamese** (`Asia/Ho_Chi_Minh`, `UTC+7`).
- **Banned Fonts:** `Inter` is strictly banned. All serif fonts (`Times New Roman`, `Georgia`, `Garamond`, `Fraunces`, etc.) are strictly banned in this transit/telemetry interface.

---

## 4. Component Stylings

- **Buttons:**
  - Flat surface with tactile press feedback (`active:translate-y-[1px]`), zero neon outer glow, minimum `44px` height/hit-target (`min-h-[44px]`) on primary and touch controls (compact toolbar icon buttons use `min-h-[44px] min-w-[44px]` hit areas).
  - **Primary:** FPT Orange `#f37021` fill, `#ffffff` ink, hover `#dc5f14`.
  - **Secondary / Ghost:** Transparent or Pure Surface fill, `1px` Whisper Border, Navy Ink `#0f172a` text, subtle slate hover tint.
  - **Incident / Danger Action:** Soft red tint `rgba(220, 38, 38, 0.10)` with `#dc2626` ink and `1px` border (`rgba(220, 38, 38, 0.25)`). Used for *Kẹt xe*, *Sắp hết xăng (10%)*, and prominent 1-click **`Đổ đầy 100%`** recovery when halted at `"Hết xăng (0%)"`.
- **Panels & Cards:**
  - Floating overlays (`TransitSidebar`, `SimulatorDock`, `StopEtaPopup`, `EmbedHudCard`) use `16px` (`1rem`) corner radius, `1px` Whisper Border, and a single diffused slate-tinted shadow (`0 12px 32px -12px rgba(15, 23, 42, 0.16)`).
  - Inside dense panels (`RouteStopTimeline`, `VehicleControlCard` list, `TelemetryLogPanel`), separate items with `1px` Whisper Border horizontal dividers and negative space — avoid nesting rounded cards inside cards.
- **Inputs & Selectors:**
  - Label above input, helper text optional, inline validation error below. Never use floating placeholder labels.
  - Focus state: `2px` FPT Orange ring (`#f37021`) with `2px` offset.
- **Iconography:**
  - Exclusively `lucide-react` (`1.75px` stroke width) and minimal purpose-built inline SVGs (directional bus icon, typed stop pins). **0% emojis** anywhere in the DOM.
- **Loading States:**
  - Dimension-matched **skeleton shimmer loaders** mirroring route rows, ETA rows, and vehicle cards while fetching `active-trips` or initial `/embed` state. Generic circular spinning loaders are banned.
- **Empty & Error States:**
  - Composed, actionable Vietnamese states — never a bare `"Không có dữ liệu"` string:
    - *No active trips in Live mode:* Explains no active trips returned from F-BUS with 1-click **"Chuyển sang Mock Thủ Đức"** and **"Làm mới"** buttons.
    - *Out of fuel (`0%`):* Vehicle stays halted with crisp red badge **`Hết xăng (0%)`** and inline 1-click **`Đổ đầy 100%`** CTA (clicking **`Chạy lại từ đầu`** restores default trip fuel).
    - *Auth error (`401/403`):* Inline red banner inside `SimulatorDock` indicating outbound pings paused after 5 consecutive auth failures, with direct key input and resume action.

---

## 5. Layout Principles & Responsive Rules

- **Viewport Safety:** Full-height map shells MUST use `min-h-[100dvh]` / `h-[100dvh]` — NEVER `h-screen` (prevents iOS Safari address-bar jump).
- **Spatial Architecture (`/`):**
  - Full-bleed MapLibre GL JS canvas (`inset-0`) as base layer.
  - **Top Bar:** Slim translucent telemetry strip (App mark, `UTC+7` simulated clock + rush-hour badge, `1x / 5x / 10x` segmented control, `Light / Dark Radar` toggle, `Mock / Live` status pill).
  - **Left Panel (`TransitSidebar`):** `360px` fixed width on desktop (`>= 1024px`), two clean tabs (*Tra cứu tuyến* and *Tìm lộ trình*), collapsible via toggle button so operators can maximize map space.
  - **Bottom-Right Panel (`SimulatorDock`):** Collapsible Liquid Glass control deck (`Thu gọn` / `Mở rộng`) with vehicle cards, quick rush-hour jump (`07:15`, `17:30`), `Auto-Loop` switch, and compact 20-row `TelemetryLogPanel`.
  - **Unified Stop Click (`StopEtaPopup`):** Clicking any stop marker opens one unified popup showing incoming buses + congestion-aware ETA AND `[Đi từ đây]` / `[Đến đây]` quick buttons that feed directly into *Tìm lộ trình* (eliminating competing click modes).
- **Dynamic `fitBounds` Padding:** Every `map.fitBounds(...)` call MUST compute viewport padding dynamically from the currently open panels (`left: sidebarOpen ? 392 : 48`, `bottom: dockExpanded ? 260 : 88`, `top: 84`, `right: 48` on desktop; symmetric compact padding on mobile) so highlighted routes and buses are never obscured behind panels.
- **Chrome-Free Embed (`/embed`):** Zero sidebar, zero simulator dock. Displays only the vector map, a compact `EmbedHudCard` (`top-left`, max `280px` wide), and a `44px` `[Bám theo xe]` toggle (`bottom-right`).
- **Mobile Collapse (`< 768px`):**
  - All multi-column panels collapse to single-column bottom sheets / drawers.
  - Zero horizontal overflow (`overflow-x-hidden`).
  - Every tappable control meets `>= 44px` minimum touch target.

---

## 6. Motion & Interaction

- **GPU-Only Animation Budget:** Animate exclusively `transform` and `opacity`. Never animate layout properties (`top`, `left`, `width`, `height`). Honor `@media (prefers-reduced-motion: reduce)`.
- **Panel & Control Choreography:** Smooth spring-like easing (`cubic-bezier(0.22, 1, 0.36, 1)`, `220ms–280ms`) for drawer slide, dock collapse, and banner entry; subtle staggered reveal (`30ms` step) for route/ETA lists when switching tabs.
- **Perpetual Micro-Interactions:** Subtle `opacity` pulse (`2s` ease-in-out) on active `LIVE` status dot and active rush-hour hotspot map fill opacity — restrained, never distracting.
- **60fps Vehicle Kinematics (`BusMarkerLayer`):**
  - **Outer Marker Integrity:** NEVER apply CSS `transform` or `transition-transform` to the outer `maplibregl.Marker` element (MapLibre updates `transform: translate(...)` on every camera/position frame).
  - **Inner Rotation + Horizontal Pill:** Apply `transform: rotate(${headingDeg}deg)` strictly to the inner directional bus `<svg>`, keeping the `vehicleCode` badge (`"01"`, `"02"`, `"03"`) strictly horizontal (`0deg`) with high contrast.
  - **Shortest-Angle Heading Lerp:** Interpolate heading smoothly at 60fps across `359° ↔ 0°` via signed shortest angular delta `((((target - current) % 360) + 540) % 360) - 180`.
  - **Instant Snap on Auto-Loop Reset:** When `nextProgressKm < prevProgressKm` (loop wrap to stop #1), snap interpolated coordinates and heading immediately in 1 frame (never glide backward across the city).
  - **User-Only `Follow Bus` Cancel:** Listen to map `dragstart` / `zoomstart` and cancel `Follow Bus` ONLY when `Boolean(e.originalEvent)` is `true`, preventing programmatic `easeTo`/`flyTo` camera tracking from cancelling itself.

---

## 7. Anti-Patterns (Strictly Banned)

1. **0% Emojis in UI:** Never render Unicode emojis (bus, clock, fuel pump, warning triangle, traffic light, target, magnifying glass, sun/moon, colored circles, etc.) anywhere in buttons, badges, popups, headers, or logs — use `lucide-react` or custom SVGs exclusively.
2. **No `Inter` Font & No Serif Fonts:** Stick strictly to `Plus Jakarta Sans` + `Public Sans` + `JetBrains Mono` (+ `"Noto Sans Bold"` inside MapLibre symbol layers).
3. **No Pure Black (`#000000`):** Always use Navy Ink `#0f172a` or Radar Abyss `#0b1120`.
4. **No Purple/Cyan AI Neon Aesthetic:** No neon outer box-shadow glows, no multi-stop rainbow/purple gradients, no gradient headline text.
5. **No Generic Circular Spinners:** Use geometry-matched skeleton shimmer placeholders.
6. **No Fake Metrics or Decorative Dashboards:** Never invent SLA percentages (`"99.98% UPTIME"`), fabricated latency numbers, or filler KPI cards. Every displayed number must come from live simulation or real HTTP responses.
7. **No `h-screen` or Unpadded `fitBounds`:** Always use `100dvh` and panel-aware map padding.
8. **No `LABEL // 2026` or AI Copywriting Clichés:** Keep Vietnamese transit copy direct, operational, and concise.
