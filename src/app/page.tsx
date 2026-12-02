import { Bus, MapPin } from "lucide-react";
import { MOCK_ACTIVE_TRIPS, THUDUC_STOPS } from "@/data/thuduc-stops";

// ponytail: minimal foundation shell until T-07..T-10 mount MapCanvas, TransitSidebar, and SimulatorDock
export default function HomePage() {
  return (
    <main className="flex min-h-[100dvh] flex-col justify-between bg-[var(--color-canvas)] px-6 py-8 text-[var(--color-fpt-navy)]">
      <header className="flex items-center justify-between border-b border-[rgba(15,23,42,0.08)] pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--color-fpt-orange)] text-white">
            <Bus className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold leading-tight">GPS-Bus Thủ Đức</h1>
            <p className="text-sm text-[var(--color-muted-slate)]">
              Bản đồ tuyến F-BUS và trung tâm mô phỏng tín hiệu định vị
            </p>
          </div>
        </div>
        <span className="liquid-glass inline-flex min-h-[44px] items-center rounded-full px-4 font-mono text-xs font-semibold tabular-nums text-[var(--color-fpt-navy)]">
          {THUDUC_STOPS.length} TRẠM / {MOCK_ACTIVE_TRIPS.length} TUYẾN
        </span>
      </header>

      <section className="mx-auto my-8 w-full max-w-2xl rounded-2xl border border-[rgba(15,23,42,0.08)] bg-white p-6 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.16)]">
        <h2 className="text-base font-bold">Nền tảng dữ liệu tuyến TP. Thủ Đức</h2>
        <p className="mt-1 max-w-[65ch] text-sm leading-relaxed text-[var(--color-muted-slate)]">
          Hệ thống đã nạp sẵn danh mục trạm chuẩn và lộ trình bám đường thực tế cho các tuyến mô phỏng.
        </p>

        <ul className="mt-4 divide-y divide-[rgba(15,23,42,0.08)] border-t border-[rgba(15,23,42,0.08)]">
          {MOCK_ACTIVE_TRIPS.map((trip) => (
            <li key={trip.tripId} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-[var(--color-fpt-orange-tint)] px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--color-fpt-orange)]">
                    {trip.routeCode}
                  </span>
                  <span className="truncate text-sm font-semibold">{trip.routeName}</span>
                </div>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-[var(--color-caption-slate)]">
                  <MapPin className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">
                    {trip.stops.map((stop) => stop.name).join(" → ")}
                  </span>
                </p>
              </div>
              <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-[var(--color-muted-slate)]">
                Xe {trip.vehicleCode}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <footer className="border-t border-[rgba(15,23,42,0.08)] pt-4 text-xs text-[var(--color-caption-slate)]">
        F-BUS Telemetry Companion · TP. Thủ Đức (UTC+7)
      </footer>
    </main>
  );
}
