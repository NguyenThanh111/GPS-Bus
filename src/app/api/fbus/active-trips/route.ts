import { NextRequest, NextResponse } from "next/server";
import {
  normalizeActiveTripsResponse,
  resolveFbusRequestTarget,
} from "@/lib/fbusNormalizer";

const ACTIVE_TRIPS_TIMEOUT_MS = 5000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const overrideBaseUrl =
    request.headers.get("x-fbus-base-url") ?? request.nextUrl.searchParams.get("baseUrl");
  const overrideTelemetryKey = request.headers.get("x-telemetry-key");

  const target = resolveFbusRequestTarget({
    overrideBaseUrl,
    overrideTelemetryKey,
  });

  if (!target.ok) {
    return NextResponse.json(
      { error: target.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (target.telemetryKey) {
    headers["X-Telemetry-Key"] = target.telemetryKey;
  }

  try {
    const upstreamRes = await fetch(`${target.baseUrl}/api/telemetry/active-trips`, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(ACTIVE_TRIPS_TIMEOUT_MS),
      cache: "no-store",
    });

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      return NextResponse.json(
        {
          error: "F-BUS Backend trả về chuyển hướng (redirect) không được phép.",
          upstreamStatus: upstreamRes.status,
        },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }

    const rawText = await upstreamRes.text();

    if (!upstreamRes.ok) {
      const status =
        upstreamRes.status === 401 || upstreamRes.status === 403
          ? upstreamRes.status
          : upstreamRes.status >= 500
            ? 502
            : upstreamRes.status;

      return NextResponse.json(
        {
          error:
            upstreamRes.status === 401 || upstreamRes.status === 403
              ? "Xác thực X-Telemetry-Key thất bại trên F-BUS Backend."
              : `F-BUS Backend trả về lỗi HTTP ${upstreamRes.status}.`,
          upstreamStatus: upstreamRes.status,
        },
        { status, headers: NO_STORE_HEADERS },
      );
    }

    let parsed: unknown = [];
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return NextResponse.json(
          { error: "Phản hồi JSON từ F-BUS active-trips không hợp lệ." },
          { status: 502, headers: NO_STORE_HEADERS },
        );
      }
    }

    const normalized = normalizeActiveTripsResponse(parsed);
    return NextResponse.json(normalized, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
    if (isTimeoutError(error)) {
      return NextResponse.json(
        { error: "Hết thời gian chờ (5s) khi gọi F-BUS active-trips." },
        { status: 504, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { error: "Không thể kết nối tới F-BUS Backend." },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}
