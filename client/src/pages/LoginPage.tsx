import { CircleAlert, KeyRound, Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useDemoLogin, useLogin, useMe } from '../api/hooks.ts';

export function LoginPage() {
  const me = useMe();
  const login = useLogin();
  const demo = useDemoLogin().data;
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  if (me.data) return <Navigate to="/" replace />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ email, password }, { onSuccess: () => navigate('/', { replace: true }) });
  };

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <form onSubmit={submit} className="card flex w-full max-w-sm flex-col gap-4">
        <div>
          <h1 className="text-2xl font-bold text-brand-900">iFEED</h1>
          <p className="text-slate-700">Fish cage monitoring and feeding</p>
        </div>
        <div>
          <label htmlFor="email" className="label">
            Email
          </label>
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="password" className="label">
            Password
          </label>
          <input
            id="password"
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {demo && (
          <section aria-labelledby="demo-title" className="rounded-lg border-2 border-brand-700 bg-brand-50 p-3 text-slate-900">
            <h2 id="demo-title" className="flex items-center gap-2 font-semibold text-brand-900">
              <KeyRound aria-hidden className="size-5" />
              Demo login
            </h2>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-slate-700">Email</dt>
              <dd className="font-mono break-all">{demo.email}</dd>
              <dt className="text-slate-700">Password</dt>
              <dd className="font-mono break-all">{demo.password}</dd>
            </dl>
            <button
              type="button"
              className="btn-secondary mt-3 w-full"
              onClick={() => {
                setEmail(demo.email);
                setPassword(demo.password);
              }}
            >
              Fill in demo login
            </button>
          </section>
        )}
        {login.error && (
          <p role="alert" className="flex gap-2 rounded-lg border-2 border-red-700 bg-red-50 p-3 font-semibold text-red-900">
            <CircleAlert aria-hidden className="mt-0.5 size-5 shrink-0" />
            {login.error.message}
          </p>
        )}
        <button type="submit" className="btn-primary" disabled={login.isPending}>
          {login.isPending && <Loader2 aria-hidden className="size-5 animate-spin" />}
          Sign in
        </button>
      </form>
    </main>
  );
}
