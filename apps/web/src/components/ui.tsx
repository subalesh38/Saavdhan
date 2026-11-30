import type { ButtonHTMLAttributes, ReactNode } from "react";

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(" ");
}

const RISK: Record<string, string> = {
  LOW: "bg-low text-white",
  MEDIUM: "bg-medium text-white",
  HIGH: "bg-high text-white",
  BLOCKED: "bg-high text-white",
};
const STATUS: Record<string, string> = {
  COMPLETED: "bg-low/15 text-low ring-1 ring-low/40",
  APPROVED: "bg-low/15 text-low ring-1 ring-low/40",
  HELD: "bg-medium/15 text-medium ring-1 ring-medium/40",
  DECLINED: "bg-high/15 text-high ring-1 ring-high/40",
  EXPIRED: "bg-high/15 text-high ring-1 ring-high/40",
  BLOCKED: "bg-high/15 text-high ring-1 ring-high/40",
};
const QUALITY: Record<string, string> = {
  OK: "bg-low/15 text-low",
  LOW: "bg-medium/15 text-medium",
  NOISE: "bg-high/15 text-high",
};

export function Chip({ children, className, testId, title }: { children: ReactNode; className?: string; testId?: string; title?: string }) {
  return (
    <span data-testid={testId} title={title} className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap", className)}>
      {children}
    </span>
  );
}

export const RiskChip = ({ level, testId }: { level: string; testId?: string }) => (
  <Chip testId={testId} className={RISK[level] ?? "bg-slate-400 text-white"}>
    {level}
  </Chip>
);

export const StatusChip = ({ status, testId }: { status: string; testId?: string }) => (
  <Chip testId={testId} className={STATUS[status] ?? "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200"}>
    {status}
  </Chip>
);

export const QualityChip = ({ q }: { q: string }) => <Chip className={QUALITY[q] ?? ""}>{q}</Chip>;

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "success" | "ghost"; label: string };

/** Button with a 44 px minimum touch target and a mandatory aria-label. */
export function Button({ variant = "primary", label, className, children, ...rest }: BtnProps) {
  const v = {
    primary: "bg-brand text-white hover:bg-brand-light",
    secondary: "bg-white text-brand ring-1 ring-brand/40 hover:bg-brand/5 dark:bg-slate-800 dark:text-blue-200 dark:ring-blue-300/40",
    danger: "bg-high text-white hover:brightness-110",
    success: "bg-low text-white hover:brightness-110",
    ghost: "bg-transparent text-slate-700 hover:bg-slate-200 dark:text-slate-200 dark:hover:bg-slate-800",
  }[variant];
  return (
    <button
      type="button"
      aria-label={label}
      className={cx("min-h-11 min-w-11 rounded-lg px-3 font-semibold transition disabled:cursor-not-allowed disabled:opacity-50", v, className)}
      {...rest}
    >
      {children ?? label}
    </button>
  );
}

export function Banner({ tone, children, testId }: { tone: "info" | "warn" | "error"; children: ReactNode; testId?: string }) {
  const t = {
    info: "bg-blue-50 text-blue-900 ring-blue-200 dark:bg-blue-950 dark:text-blue-100 dark:ring-blue-800",
    warn: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950 dark:text-amber-100 dark:ring-amber-800",
    error: "bg-red-50 text-red-900 ring-red-200 dark:bg-red-950 dark:text-red-100 dark:ring-red-800",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} data-testid={testId} className={cx("rounded-lg px-3 py-2 text-sm ring-1", t)}>
      {children}
    </div>
  );
}

export function Card({ title, children, className, actions }: { title?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={cx("rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800", className)}>
      {(title || actions) && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {title && <h3 className="font-semibold text-slate-800 dark:text-slate-100">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export const inputCls =
  "min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100";
