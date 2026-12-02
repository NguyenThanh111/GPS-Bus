# GPS-Bus — Bản Đồ Tuyến Buýt MultiGo & Telemetry Studio TP. Thủ Đức

Ứng dụng độc lập kiêm bản đồ giao thông công cộng thời gian thực chuẩn **MultiGo** và trung tâm giả lập tín hiệu GPS cho hệ thống **[F-BUS Shuttle Reservation](https://github.com/kiethk/fbus-shuttle-reservation)** tại **TP. Thủ Đức**, tối ưu triển khai trên **Vercel**.

---

## 1. Tính Năng Cốt Lõi

1. **Bản đồ Giao thông TP. Thủ Đức (`/`):**
   - Bản đồ Vector **MapLibre GL JS + OpenFreeMap** (`positron` Sáng & `dark` Dark Radar) hoàn toàn miễn phí, không cần API Key.
   - Đóng gói sẵn 29 tuyến OSRM bám sát đường thật (`src/data/thuduc-osrm-cache.json`) đạt `0ms` offline hit cho cả 3 tuyến Mock Thủ Đức lẫn toàn bộ mạng lưới tuyến F-BUS `FB-01..FB-09`.
   - `TransitSidebar` gồm tab **Tra cứu tuyến** (lọc theo khu vực Thủ Đức / tìm trạm / timeline) và tab **Tìm lộ trình** (gợi ý tuyến đi thẳng đúng chiều `stopOrder`, cộng độ trễ giờ cao điểm, dẫn link đặt chỗ sang F-BUS `/trips`).
   - Popup hợp nhất `StopEtaPopup` khi bấm bất kỳ trạm nào trên bản đồ: danh sách xe sắp tới kèm khoảng cách, ETA động và 2 nút nhanh **Đi từ đây** / **Đến đây**.
2. **Simulator Studio thu gọn & Kẹt xe Giờ Cao Điểm (`UTC+7`):**
   - Bộ máy vật lý chạy trong **Web Worker** (`20Hz`), nội suy **60fps** mượt mà (shortest-angle lerp + instant snap khi Auto-Loop).
   - Tua thời gian **`1x / 5x / 10x`** tách biệt hoàn toàn khỏi vận tốc thực tế `speedKmh` bắn về Backend; nút nhảy nhanh **`07:15 Sáng`** và **`17:30 Chiều`** kích hoạt tự động 3 vùng Hotspot kẹt xe TP. Thủ Đức (`~8 km/h`).
   - Điều khiển từng xe & toàn đoàn: **Chạy tất cả**, **Chạy cụm Thủ Đức**, **Tạm dừng**, **Chạy lại**, **Kẹt xe**, **Sắp hết xăng (10%)**, **Đổ đầy 100%**, và đổi chuyến lịch trình trong chế độ `LIVE`.
3. **BFF Proxy an toàn với F-BUS & Trang nhúng `/embed`:**
   - Proxy Server-to-Server chống CORS, chống SSRF (`new URL()` allowlist), không lộ `X-Telemetry-Key`, khóa `inFlight[tripId]`, timeout cứng `3s` cho `/ping` và tự ngắt sau 5 lỗi `401/403`.
   - Route nhúng sạch **`/embed`** (bọc `<Suspense>`, header `CSP frame-ancestors`), đồng bộ đa thiết bị qua **Upstash Redis** (`/api/fleet/state`, tự động fallback RAM + `BroadcastChannel` khi chạy local) và phát `window.postMessage` mỗi `2s`.

---

## 2. Cài Đặt & Chạy Local (`localhost:3001`)

Yêu cầu: **Node.js 22+** và **npm**.

```bash
# 1. Cài đặt thư viện
npm ci

# 2. Tạo tệp biến môi trường local
cp .env.local.example .env.local

# 3. Khởi chạy server phát triển tại http://localhost:3001
npm run dev
```

Kiểm tra chất lượng mã nguồn (đúng bộ lệnh chạy trên GitHub Actions CI):

```bash
npm run lint
TZ=UTC npm test
npm run build
```

---

## 3. Biến Môi Trường (`.env.local` & Vercel)

| Biến môi trường | Bắt buộc | Giá trị mặc định / Mẫu | Mô tả |
| :--- | :---: | :--- | :--- |
| `FBUS_API_BASE_URL` | Có (Live) | `https://fbus-shuttle-reservation.onrender.com` | URL gốc Backend F-BUS (chỉ chạy phía server BFF). |
| `FBUS_TELEMETRY_KEY` | Có (Live) | `fbus-telemetry-dev-key` | Khóa xác thực `X-Telemetry-Key` gửi lên F-BUS Backend (chỉ gửi tới URL mặc định, không bao giờ rò rỉ sang custom override URL). |
| `NEXT_PUBLIC_FBUS_WEB_URL` | Tùy chọn | `https://fbus-shuttle-reservation.vercel.app` | URL frontend F-BUS dùng cho nút *"Đặt chỗ trên F-BUS"* (`/trips`). |
| `UPSTASH_REDIS_REST_URL` | Tùy chọn | *(để trống khi chạy local)* | REST URL của Upstash Redis để đồng bộ `/embed` xuyên thiết bị trên Vercel. |
| `UPSTASH_REDIS_REST_TOKEN` | Tùy chọn | *(để trống khi chạy local)* | REST Token của Upstash Redis (tự fallback về RAM local + `BroadcastChannel` khi bỏ trống hoặc gián đoạn). |

---

## 4. Triển Khai Lên Vercel

1. Truy cập [Vercel Dashboard](https://vercel.com/new) → Import repository **`NguyenThanh111/GPS-Bus`**.
2. Giữ nguyên Framework Preset **Next.js**, Node.js Version **22.x**, Build Command `npm run build`.
3. Khai báo các biến môi trường tại **Settings → Environment Variables**:
   - `FBUS_API_BASE_URL=https://fbus-shuttle-reservation.onrender.com`
   - `FBUS_TELEMETRY_KEY=fbus-telemetry-dev-key`
   - `NEXT_PUBLIC_FBUS_WEB_URL=https://fbus-shuttle-reservation.vercel.app`
   - *(Khuyến nghị cho demo đa thiết bị)* `UPSTASH_REDIS_REST_URL` và `UPSTASH_REDIS_REST_TOKEN` từ Upstash Redis (tạo miễn phí trên Vercel Marketplace / Upstash Console).
4. Push hoặc merge PR vào nhánh **`dev`** để kiểm thử trên Preview URL, sau đó merge vào **`main`** để phát hành Production.

---

## 5. Tích Hợp Nhúng `<iframe>` `/embed` Vào `fbus-shuttle-reservation`

### 5.1. Tham số URL `/embed`

```text
https://<your-gps-bus-domain>/embed?tripId=<uuid>&vehicleCode=<encoded>&theme=light|dark&follow=true|false
```

- Tất cả query params đều tùy chọn; luôn mã hóa `encodeURIComponent(vehicleCode)` khi ghép URL.
- `next.config.ts` đã mở `Content-Security-Policy: frame-ancestors 'self' http://localhost:3000 http://localhost:3001 https://*.vercel.app;` (không đặt `X-Frame-Options`).

### 5.2. Đoạn mã React / Next.js copy-paste cho `fbus-shuttle-reservation`

```tsx
"use client";

import { useEffect, useState } from "react";

interface GpsBusTelemetryVehicle {
  tripId: string;
  vehicleCode: string;
  lat: number;
  lng: number;
  speedKmh: number;
  fuelLevelPct: number;
  currentStopOrder: number;
  headingDeg: number;
  etaToNextStopSec: number | null;
}

interface GpsBusTelemetryMessage {
  source: "gps-bus-embed";
  type: "GPS_BUS_TELEMETRY_UPDATE";
  timestamp: string;
  vehicles: GpsBusTelemetryVehicle[];
}

const GPS_BUS_ORIGIN =
  process.env.NEXT_PUBLIC_GPS_BUS_URL ?? "http://localhost:3001";

export function FbusLiveTrackingIframe({
  tripId,
  vehicleCode,
  theme = "light",
}: {
  tripId?: string;
  vehicleCode?: string;
  theme?: "light" | "dark";
}) {
  const [latest, setLatest] = useState<GpsBusTelemetryVehicle | null>(null);

  const params = new URLSearchParams({ theme, follow: "true" });
  if (tripId) params.set("tripId", tripId);
  if (vehicleCode) params.set("vehicleCode", vehicleCode);
  const iframeSrc = `${GPS_BUS_ORIGIN.replace(/\/+$/, "")}/embed?${params.toString()}`;

  useEffect(() => {
    const allowedOrigin = new URL(GPS_BUS_ORIGIN).origin;

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== allowedOrigin) return;
      const data = event.data as Partial<GpsBusTelemetryMessage> | null;
      if (
        !data ||
        data.source !== "gps-bus-embed" ||
        data.type !== "GPS_BUS_TELEMETRY_UPDATE" ||
        !Array.isArray(data.vehicles)
      ) {
        return;
      }
      setLatest(data.vehicles[0] ?? null);
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  return (
    <div className="space-y-2">
      <iframe
        src={iframeSrc}
        title="Bản đồ theo dõi xe buýt F-BUS trực tiếp"
        className="h-[480px] w-full rounded-2xl border border-slate-200"
        loading="lazy"
      />
      {latest ? (
        <p className="font-mono text-xs tabular-nums text-slate-600">
          Xe {latest.vehicleCode} · {latest.speedKmh.toFixed(1)} km/h · Xăng{" "}
          {latest.fuelLevelPct.toFixed(1)}% · Trạm #{latest.currentStopOrder}
        </p>
      ) : null}
    </div>
  );
}
```

---

## 6. Tài Liệu Kiến Trúc & Thiết Kế (`docs/`)

- [DESIGN.md](DESIGN.md) — Quy chuẩn thiết kế MultiGo + Liquid Glass (`#f37021`, `Plus Jakarta Sans` + `Public Sans` + `JetBrains Mono`, 0% emoji).
- [docs/ba/01-brief.md](docs/ba/01-brief.md) — Mục tiêu, vai trò & phạm vi MVP.
- [docs/ba/02-flows.md](docs/ba/02-flows.md) — Luồng nghiệp vụ & State Machine vòng đời xe.
- [docs/ba/03-spec.md](docs/ba/03-spec.md) — Đặc tả kỹ thuật, công thức vật lý & API Contracts.
- [docs/ba/04-tasks.md](docs/ba/04-tasks.md) — Phân rã 12 Tasks (`T-01` → `T-12`) trên GitHub Project #5.
