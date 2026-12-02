import { NextRequest, NextResponse } from "next/server";
import {
  resolveFbusRequestTarget,
  validateTelemetryPingPayload,
} from "@/lib/fbusNormalizer";

const PING_TIMEOUT_MS = 3000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function parseOptionalJsonText(rawText: string): unknown {
  if (rawText.trim().length === 0) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return rawText;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body phải là JSON hợp lệ." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const bodyObj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : null;

  const candidatePayload = bodyObj && "payload" in bodyObj ? bodyObj.payload : rawBody;
  const validatedPing = validateTelemetryPingPayload(candidatePayload);
  if (!validatedPing.ok) {
    return NextResponse.json(
      { ok: false, error: validatedPing.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const overrideBaseUrl =
    request.headers.get("x-fbus-base-url") ??
    (typeof bodyObj?.baseUrl === "string" ? bodyObj.baseUrl : null);
  const overrideTelemetryKey =
    request.headers.get("x-telemetry-key") ??
    (typeof bodyObj?.telemetryKey === "string" ? bodyObj.telemetryKey : null);

  const target = resolveFbusRequestTarget({
    overrideBaseUrl,
    overrideTelemetryKey,
  });

  if (!target.ok) {
    return NextResponse.json(
      { ok: false, error: target.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (target.telemetryKey) {
    headers["X-Telemetry-Key"] = target.telemetryKey;
  }

  const startedAtMs = Date.now();
  try {
    const upstreamRes = await fetch(`${target.baseUrl}/api/telemetry/ping`, {
      method: "POST",
      headers,
      body: JSON.stringify(validatedPing.payload),
      redirect: "manual",
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      cache: "no-store",
    });

    const latencyMs = Math.max(0, Date.now() - startedAtMs);
    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      return NextResponse.json(
        {
          ok: false,
          upstreamStatus: upstreamRes.status,
          latencyMs,
          error: "F-BUS /ping trả về chuyển hướng (redirect) không được phép.",
        },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }

    // Read text before JSON.parse so 200/202/204 empty responses succeed cleanly
    const rawText = await upstreamRes.text();
    const data = parseOptionalJsonText(rawText);

    if (!upstreamRes.ok) {
      const status =
        upstreamRes.status === 401 || upstreamRes.status === 403
          ? upstreamRes.status
          : upstreamRes.status >= 500
            ? 502
            : upstreamRes.status;

      return NextResponse.json(
        {
          ok: false,
          upstreamStatus: upstreamRes.status,
          latencyMs,
          error:
            upstreamRes.status === 401 || upstreamRes.status === 403
              ? "Xác thực X-Telemetry-Key thất bại trên F-BUS Backend."
              : `F-BUS /ping trả về HTTP ${upstreamRes.status}.`,
          data,
        },
        { status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        upstreamStatus: upstreamRes.status,
        latencyMs,
        data,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAtMs);
    if (isTimeoutError(error)) {
      return NextResponse.json(
        {
          ok: false,
          upstreamStatus: null,
          latencyMs,
          error: "Hết thời gian chờ (3s) khi bắn telemetry /ping.",
        },
        { status: 504, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        ok: false,
        upstreamStatus: null,
        latencyMs,
        error: "Không thể kết nối tới F-BUS /ping.",
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}
