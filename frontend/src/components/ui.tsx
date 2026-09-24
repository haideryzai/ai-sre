import type { ReactNode } from 'react';

/** Shared presentation bits. Kept tiny and local — one visual language across
 *  the incident, approval, audit and settings screens without a UI kit. */

export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="p-6 space-y-6 max-w-5xl">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">{title}</h1>
        {actions}
      </div>
      {children}
    </div>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-white/10 bg-[#0d1117] ${className}`}>{children}</div>;
}

export function List({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-white/10 divide-y divide-white/5">{children}</div>;
}

export function Row({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <div className={`px-4 py-3 text-sm ${muted ? 'text-white/40' : ''}`}>{children}</div>;
}

const severityTone: Record<string, string> = {
  critical: 'border-red-500/40 bg-red-500/10 text-red-300',
  major: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
  minor: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  info: 'border-white/15 bg-white/5 text-white/60',
  open: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  investigating: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  mitigated: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  resolved: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  pending: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  approved: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  executed: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  succeeded: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  rejected: 'border-white/15 bg-white/5 text-white/50',
  failed: 'border-red-500/40 bg-red-500/10 text-red-300',
};

export function Badge({ value }: { value: string }) {
  const tone = severityTone[value] ?? 'border-white/15 bg-white/5 text-white/60';
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] mono ${tone}`}>{value}</span>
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
      ? 'bg-cyan-500 text-black hover:bg-cyan-400'
      : variant === 'danger'
        ? 'border border-red-500/40 text-red-300 hover:bg-red-500/10'
        : 'border border-white/10 text-white/70 hover:bg-white/5';
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${tone}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-white/50">{label}</span>
      {children}
    </label>
  );
}

export const inputClass =
  'w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50';

export function Empty({ children }: { children: ReactNode }) {
  return <Row muted>{children}</Row>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="text-sm text-red-400">{(error as Error).message}</div>;
}

export function timeAgo(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
