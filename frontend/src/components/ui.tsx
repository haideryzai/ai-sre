import type { ReactNode } from 'react';

/** Shared presentation bits. Kept tiny and local — one visual language across
 *  the incident, approval, audit and settings screens without a UI kit. */

export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="px-6 py-8 space-y-6 max-w-5xl">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-[28px] font-bold tracking-tight">{title}</h1>
        {actions}
      </div>
      {children}
    </div>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-ink/5 ${className}`}>{children}</div>;
}

export function List({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl bg-surface ring-1 ring-ink/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] divide-y divide-ink/5 overflow-hidden">{children}</div>;
}

export function Row({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <div className={`px-4 py-3 text-sm ${muted ? 'text-ink/40' : ''}`}>{children}</div>;
}

const severityTone: Record<string, string> = {
  critical: 'border-transparent bg-red-500/10 text-red-600',
  major: 'border-transparent bg-orange-500/10 text-orange-600',
  minor: 'border-transparent bg-amber-500/10 text-amber-600',
  info: 'border-transparent bg-ink/5 text-ink/60',
  open: 'border-accent/40 bg-accent/10 text-accent',
  investigating: 'border-accent/40 bg-accent/10 text-accent',
  mitigated: 'border-transparent bg-amber-500/10 text-amber-600',
  resolved: 'border-transparent bg-emerald-500/10 text-emerald-600',
  pending: 'border-transparent bg-amber-500/10 text-amber-600',
  approved: 'border-accent/40 bg-accent/10 text-accent',
  executed: 'border-transparent bg-emerald-500/10 text-emerald-600',
  succeeded: 'border-transparent bg-emerald-500/10 text-emerald-600',
  rejected: 'border-ink/15 bg-ink/5 text-ink/50',
  failed: 'border-transparent bg-red-500/10 text-red-600',
};

export function Badge({ value }: { value: string }) {
  const tone = severityTone[value] ?? 'border-transparent bg-ink/5 text-ink/60';
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}>{value}</span>
  );
}

export function Button({
  children,
  onClick,
  type = 'button',
  variant = 'default',
  disabled,
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit';
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
}) {
  const tone =
    variant === 'primary'
      ? 'bg-accent text-white hover:bg-accent/90'
      : variant === 'danger'
        ? 'bg-red-500/10 text-red-600 hover:bg-red-500/15'
        : 'bg-ink/5 text-accent hover:bg-ink/10';
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full px-4 py-1.5 text-sm font-medium transition active:scale-[0.97] disabled:opacity-50 ${tone}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-ink/50">{label}</span>
      {children}
    </label>
  );
}

export const inputClass =
  'w-full rounded-xl bg-ink/5 border border-transparent px-3 py-2 text-sm outline-none transition focus:bg-surface focus:border-accent/50 focus:ring-4 focus:ring-accent/10';

export function Empty({ children }: { children: ReactNode }) {
  return <Row muted>{children}</Row>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="text-sm text-red-600">{(error as Error).message}</div>;
}

export function timeAgo(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
