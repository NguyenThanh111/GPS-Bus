import type { HTMLAttributes, ReactNode } from "react";

export interface GlassPanelProps extends HTMLAttributes<HTMLDivElement> {
  dark?: boolean;
  children: ReactNode;
}

export function GlassPanel({
  dark = false,
  className = "",
  children,
  ...rest
}: GlassPanelProps) {
  return (
    <div
      className={`rounded-2xl ${dark ? "liquid-glass-dark" : "liquid-glass"} ${className}`.trim()}
      {...rest}
    >
      {children}
    </div>
  );
}
