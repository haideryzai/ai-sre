import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';

const nav = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/chat', label: 'AI Chat', end: false },
  { to: '/metrics', label: 'Metrics', end: false },
  { to: '/incidents', label: 'Incidents', end: false },
  { to: '/approvals', label: 'Approvals', end: false },
  { to: '/audit', label: 'Audit log', end: false },
  { to: '/settings', label: 'Settings', end: false },
];

export default function Layout() {
  const { user, org, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="flex h-full">
      <aside className="w-60 shrink-0 border-r border-ink/5 bg-surface/70 backdrop-blur-xl flex flex-col">
        <div className="flex items-center gap-3 px-5 pt-6 pb-4">
          <div className="grid h-9 w-9 place-items-center rounded-[10px] bg-gradient-to-br from-[#5ac8fa] to-accent text-white text-sm font-bold shadow-sm">
            AI
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight">SRE Copilot</div>
            <div className="text-xs text-ink/40 capitalize">{org?.role ?? '—'}</div>
          </div>
        </div>
        <nav className="flex-1 px-3 space-y-0.5">
          {nav.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `block rounded-[10px] px-3 py-2 text-[15px] transition ${
                  isActive ? 'bg-accent text-white font-medium shadow-sm' : 'text-ink/80 hover:bg-ink/5'
                }`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="m-3 rounded-2xl bg-ink/[0.03] p-3 text-xs">
          <div className="truncate text-ink/50 mb-2">{user?.email}</div>
          <button
            onClick={() => {
              logout();
              navigate('/login');
            }}
            className="w-full rounded-full bg-surface ring-1 ring-ink/10 px-3 py-1.5 font-medium text-red-600 transition hover:bg-red-500/5 active:scale-[0.98]"
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}
