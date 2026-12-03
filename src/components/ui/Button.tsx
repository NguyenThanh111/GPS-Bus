import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  dark?: boolean;
  children: ReactNode;
}

const LIGHT_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-fpt-orange text-white border border-fpt-orange hover:bg-fpt-orange-hover disabled:opacity-50",
  secondary:
    "bg-surface text-fpt-navy border border-whisper-border hover:bg-slate-100 disabled:opacity-50",
  ghost:
    "bg-transparent text-fpt-navy border border-transparent hover:bg-slate-100 disabled:opacity-50",
  danger:
    "bg-[#dc2626]/10 text-[#b91c1c] border border-[#dc2626]/25 hover:bg-[#dc2626]/18 disabled:opacity-50",
};

const DARK_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-fpt-orange text-white border border-fpt-orange hover:bg-fpt-orange-hover disabled:opacity-50",
  secondary:
    "bg-slate-800/80 text-slate-50 border border-glass-border hover:bg-slate-700/80 disabled:opacity-50",
  ghost:
    "bg-transparent text-slate-100 border border-transparent hover:bg-slate-800/70 disabled:opacity-50",
  danger:
    "bg-[#dc2626]/18 text-[#fca5a5] border border-[#dc2626]/40 hover:bg-[#dc2626]/28 disabled:opacity-50",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  md: "min-h-[44px] px-4 py-2 text-sm",
  sm: "min-h-[44px] px-3 py-1.5 text-xs",
  icon: "min-h-[44px] min-w-[44px] p-0",
};

export function Button({
  variant = "secondary",
  size = "md",
  dark = false,
  type = "button",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  const palette = dark ? DARK_VARIANT_CLASSES[variant] : LIGHT_VARIANT_CLASSES[variant];
  return (
    <button
      type={type}
      className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl font-semibold transition-colors duration-150 active:translate-y-[1px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange disabled:cursor-not-allowed disabled:active:translate-y-0 ${SIZE_CLASSES[size]} ${palette} ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}
