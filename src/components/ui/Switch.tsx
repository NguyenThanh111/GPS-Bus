"use client";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  dark?: boolean;
  id?: string;
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  dark = false,
  id,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={`group flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange disabled:cursor-not-allowed disabled:opacity-50 ${
        dark ? "hover:bg-slate-800/60" : "hover:bg-slate-100/80"
      }`}
    >
      <span className="min-w-0">
        <span
          className={`block text-sm font-semibold leading-5 ${
            dark ? "text-slate-50" : "text-fpt-navy"
          }`}
        >
          {label}
        </span>
        {description ? (
          <span
            className={`mt-0.5 block text-xs leading-4 ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            {description}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 ${
          checked
            ? "border-fpt-orange bg-fpt-orange"
            : dark
              ? "border-glass-border bg-slate-700"
              : "border-whisper-border bg-slate-200"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${
            checked ? "translate-x-5" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}
