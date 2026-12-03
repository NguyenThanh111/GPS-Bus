import type { HTMLAttributes } from "react";

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  dark?: boolean;
}

export function Skeleton({ dark = false, className = "", ...rest }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`gps-bus-skeleton rounded-lg ${dark ? "gps-bus-skeleton-dark" : ""} ${className}`.trim()}
      {...rest}
    />
  );
}

export function RouteListSkeleton({
  rows = 4,
  dark = false,
}: {
  rows?: number;
  dark?: boolean;
}) {
  return (
    <div
      role="status"
      aria-label="Đang tải danh sách tuyến"
      className={`divide-y ${dark ? "divide-glass-border" : "divide-whisper-border"}`}
    >
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="space-y-2.5 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton dark={dark} className="h-5 w-16 rounded-full" />
            <Skeleton dark={dark} className="h-5 w-24 rounded-full" />
          </div>
          <Skeleton dark={dark} className="h-4 w-4/5" />
          <Skeleton dark={dark} className="h-3.5 w-3/5" />
        </div>
      ))}
    </div>
  );
}
