import type { HTMLAttributes, ReactNode } from "react";

export type BadgeVariant = "neutral" | "orange" | "live" | "warning" | "critical";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  dark?: boolean;
  children: ReactNode;
}

const LIGHT_VARIANT_CLASSES: Record<BadgeVariant, string> = {
  neutral: "bg-slate-100 text-muted-slate border-whisper-border",
  orange: "bg-fpt-orange-tint text-fpt-orange border-fpt-orange/20",
  live: "bg-[#16a34a]/12 text-[#16a34a] border-[#16a34a]/25",
  warning: "bg-[#d97706]/12 text-[#d97706] border-[#d97706]/25",
  critical: "bg-[#dc2626]/12 text-[#dc2626] border-[#dc2626]/25",
};

const DARK_VARIANT_CLASSES: Record<BadgeVariant, string> = {
  neutral: "bg-slate-800/80 text-slate-200 border-glass-border",
  orange: "bg-fpt-orange/20 text-[#fb923c] border-fpt-orange/35",
  live: "bg-[#16a34a]/20 text-[#4ade80] border-[#16a34a]/35",
  warning: "bg-[#d97706]/20 text-[#fbbf24] border-[#d97706]/35",
  critical: "bg-[#dc2626]/22 text-[#f87171] border-[#dc2626]/40",
};

export function Badge({
  variant = "neutral",
  dark = false,
  className = "",
  children,
  ...rest
}: BadgeProps) {
  const palette = dark ? DARK_VARIANT_CLASSES[variant] : LIGHT_VARIANT_CLASSES[variant];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-5 ${palette} ${className}`.trim()}
      {...rest}
    >
      {children}
    </span>
  );
}
