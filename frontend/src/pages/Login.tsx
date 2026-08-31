import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';

export default function Login() {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, orgName);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="h-full grid place-items-center">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm rounded-xl border border-white/10 bg-[#0d1117] p-6 space-y-4"
      >
        <div>
          <h1 className="text-lg font-semibold">AI SRE Copilot</h1>
          <p className="text-sm text-white/40">
            {mode === 'login' ? 'Sign in to your org' : 'Create an org'}
          </p>
        </div>

        <label className="block space-y-1">
          <span className="text-xs text-white/50">Email</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-xs text-white/50">Password</span>
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50"
          />
        </label>

        {mode === 'register' && (
          <label className="block space-y-1">
            <span className="text-xs text-white/50">Organization name</span>
            <input
              type="text"
              required
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50"
            />
          </label>
        )}

        {error && <div className="text-sm text-red-400">{error}</div>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-cyan-500 text-black font-medium py-2 text-sm hover:bg-cyan-400 disabled:opacity-50"
        >
          {busy ? '…' : mode === 'login' ? 'Sign in' : 'Create org'}
        </button>

        <button
          type="button"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(null);
          }}
          className="w-full text-xs text-white/50 hover:text-white/80"
        >
          {mode === 'login' ? 'Need an org? Register' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
