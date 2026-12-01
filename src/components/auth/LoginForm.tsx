import React, { useState, useRef } from 'react';
import { pb, formatPocketBaseError } from '../../lib/pocketbase';
export { LoginScreen } from './LoginScreen';

export interface LoginFormProps {
  onSuccess?: (sessionUser: { id: string; email?: string | null }) => void;
  redirectTo?: string;
}

export default function LoginForm({ onSuccess, redirectTo }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submittingRef = useRef(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submittingRef.current) return;

    const rawIdentifier = email.trim();
    const cleanEmail = rawIdentifier.toLowerCase();
    if (!cleanEmail || !password) {
      setErrorMsg('Please enter your email and password.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      pb.authStore.clear();
      let authData: any = null;
      let directErr: any = null;
      const trimmedPass = password.trim();
      const emailCandidates = Array.from(new Set([cleanEmail, rawIdentifier].filter(Boolean)));
      const passCandidates = Array.from(new Set([password, trimmedPass].filter(Boolean)));

      outerLoop: for (const candidateEmail of emailCandidates) {
        for (const candidatePass of passCandidates) {
          try {
            authData = await pb.collection('users').authWithPassword(candidateEmail, candidatePass);
            if (authData?.record) {
              directErr = null;
              break outerLoop;
            }
          } catch (attemptErr: any) {
            if (!directErr) {
              directErr = attemptErr;
            }
            const attemptStatus = Number(attemptErr?.status ?? attemptErr?.response?.code ?? 0);
            if (attemptStatus === 0) {
              break outerLoop;
            }
          }
        }
      }

      if (!authData && directErr) {
        try {
          const proxyRes = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: rawIdentifier, password }),
          });
          const proxyJson = await proxyRes.json().catch(() => null);
          if (proxyRes.ok && proxyJson?.success && (proxyJson.record || proxyJson.profile || proxyJson.user)) {
            const pbRecord = proxyJson.record || proxyJson.profile || proxyJson.user;
            if (proxyJson.token) {
              pb.authStore.save(String(proxyJson.token), pbRecord);
            }
            authData = { token: proxyJson.token, record: pbRecord };
          } else if (proxyRes.status === 403 && proxyJson?.error) {
            setErrorMsg(String(proxyJson.error));
            return;
          } else if (Number(directErr?.status ?? directErr?.response?.code ?? 0) === 0 && proxyJson?.error) {
            setErrorMsg(String(proxyJson.error));
            return;
          }
        } catch {
          // fall through to directErr formatting
        }
        if (!authData) {
          throw directErr;
        }
      }

      const record: any = authData?.record;
      if (record && Boolean(record.is_suspended ?? record.isSuspended)) {
        pb.authStore.clear();
        setErrorMsg(
          `This account is SUSPENDED: ${record.suspended_reason || record.suspendedReason || 'Access restricted by Super Admin.'}`
        );
        return;
      }

      if (record) {
        onSuccess?.({ id: record.id, email: record.email });
        if (redirectTo && typeof window !== 'undefined') {
          window.location.assign(redirectTo);
        }
      }
    } catch (err: any) {
      setErrorMsg(formatPocketBaseError(err, 'Invalid email or password.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-5">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Sign In</h1>
          <p className="text-xs text-gray-500 mt-1">
            Enter your account credentials to continue.
          </p>
        </div>

        {errorMsg && (
          <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-xs font-semibold text-gray-700 mb-1">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@firm.com"
              className="w-full px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-gray-700 mb-1">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition cursor-pointer"
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
