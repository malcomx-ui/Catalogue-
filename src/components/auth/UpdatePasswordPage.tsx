import React, { useState, useEffect } from 'react';
import { pb, formatPocketBaseError } from '../../lib/pocketbase';
import { clearCachedUserProfile } from '../../lib/supabase';

export interface UpdatePasswordPageProps {
  onPasswordUpdated?: () => void;
  onCancel?: () => void;
  router?: { push: (path: string) => void };
}

function extractRecoveryToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const searchParams = new URLSearchParams(window.location.search || '');
    const fromSearch = searchParams.get('token');
    if (fromSearch) return fromSearch.trim();

    const hash = window.location.hash || '';
    const cleanHash = hash.startsWith('#') ? hash.slice(1) : hash;
    const hashQueryIdx = cleanHash.indexOf('?');
    const hashQuery = hashQueryIdx >= 0 ? cleanHash.slice(hashQueryIdx + 1) : cleanHash;
    const hashParams = new URLSearchParams(hashQuery);
    const fromHash = hashParams.get('token');
    if (fromHash) return fromHash.trim();

    // Support path-based and hash-path-based reset links:
    // /confirm-password-reset/<token>, /reset-password/<token>, #/auth/confirm-password-reset/<token>
    const hashPath = hashQueryIdx >= 0 ? cleanHash.slice(0, hashQueryIdx) : cleanHash;
    const pathCandidates = [window.location.pathname || '', hashPath];
    for (const candidate of pathCandidates) {
      const match = candidate.match(
        /(?:confirm-password-reset|reset-password|update-password)\/([^/?#]+)/i
      );
      if (match && match[1]) {
        return decodeURIComponent(match[1]).trim();
      }
    }
  } catch {}
  return null;
}

export default function UpdatePasswordPage({ onPasswordUpdated, router }: UpdatePasswordPageProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recoveryToken, setRecoveryToken] = useState<string | null>(() => extractRecoveryToken());

  const isSignedInWithoutToken = Boolean(!recoveryToken && pb.authStore.isValid && pb.authStore.record?.id);

  useEffect(() => {
    const syncToken = () => {
      const token = extractRecoveryToken();
      setRecoveryToken(token);
      if (token) {
        setMessage('You can now enter your new password.');
      }
    };
    syncToken();
    window.addEventListener('hashchange', syncToken);
    return () => window.removeEventListener('hashchange', syncToken);
  }, []);

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      const cleanPass = password.trim();
      const cleanConfirm = confirmPassword.trim();
      const cleanCurrent = currentPassword.trim();
      if (cleanPass.length < 8) {
        throw new Error('Password must be at least 8 characters long.');
      }
      if (cleanPass !== cleanConfirm) {
        throw new Error('Passwords do not match. Please verify both fields.');
      }

      const token = recoveryToken || extractRecoveryToken();
      if (token) {
        await pb.collection('users').confirmPasswordReset(token, cleanPass, cleanPass);
        // Clear any stale cached session so the user signs in cleanly with the newly set password
        pb.authStore.clear();
        clearCachedUserProfile();
      } else if (pb.authStore.isValid && pb.authStore.record?.id) {
        if (!cleanCurrent) {
          throw new Error('Please enter your current password to confirm this change.');
        }
        if (cleanCurrent === cleanPass) {
          throw new Error('New password must be different from your current password.');
        }
        const userId = String(pb.authStore.record.id);
        const rawEmail = String(pb.authStore.record.email || '').trim();
        const normalizedEmail = rawEmail.toLowerCase();

        let updatedDirectly = false;
        let directErr: any = null;
        try {
          await pb.collection('users').update(userId, {
            oldPassword: cleanCurrent,
            password: cleanPass,
            passwordConfirm: cleanPass,
            must_change_password: false,
          });
          updatedDirectly = true;
        } catch (err: any) {
          directErr = err;
        }

        if (!updatedDirectly) {
          const proxyRes = await fetch('/api/auth/update-password', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(pb.authStore.token ? { Authorization: `Bearer ${pb.authStore.token}` } : {}),
            },
            body: JSON.stringify({
              userId,
              email: normalizedEmail || undefined,
              oldPassword: cleanCurrent,
              password: cleanPass,
            }),
          });
          const proxyJson = await proxyRes.json().catch(() => null);
          if (!proxyRes.ok || !proxyJson?.success) {
            throw directErr || new Error(proxyJson?.error || 'Failed to update password.');
          }
          if (proxyJson.token && proxyJson.record) {
            pb.authStore.save(String(proxyJson.token), proxyJson.record);
          }
        } else if (normalizedEmail) {
          // Re-authenticate cleanly after token rotation and sync the central server mirror
          for (const candidateEmail of Array.from(new Set([normalizedEmail, rawEmail].filter(Boolean)))) {
            try {
              const reauth = await pb.collection('users').authWithPassword(candidateEmail, cleanPass);
              if (reauth?.record) break;
            } catch {
              // try next candidate
            }
          }
          if (pb.authStore.token) {
            await fetch('/api/auth/update-password', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${pb.authStore.token}`,
              },
              body: JSON.stringify({
                userId,
                email: normalizedEmail,
                password: cleanPass,
                syncMirrorOnly: true,
              }),
            }).catch(() => {});
          }
        }
      } else {
        throw new Error('Missing or expired password reset token. Please request a new reset email.');
      }

      setMessage('Password updated successfully! Redirecting to sign in...');
      setTimeout(() => {
        if (router?.push) {
          router.push('/login');
        } else if (onPasswordUpdated) {
          onPasswordUpdated();
        } else if (typeof window !== 'undefined') {
          window.location.assign('/');
        }
      }, 1200);
    } catch (err: any) {
      setError(formatPocketBaseError(err, 'Failed to update password.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-slate-950 px-4">
      <div className="w-full max-w-sm space-y-6 bg-white dark:bg-slate-900 p-6 shadow-xs border border-slate-200/80 dark:border-slate-800 rounded-2xl">
        <div className="text-center">
          <span className="inline-block text-xs font-medium tracking-wide text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2.5 py-0.5 rounded-full border border-amber-200/80 dark:border-amber-800/80 uppercase">
            Strictly Confidential
          </span>
          <h2 className="mt-3 text-xl font-bold text-slate-900 dark:text-slate-100">Set New Password</h2>
        </div>

        <form className="space-y-4" onSubmit={handleUpdatePassword}>
          {isSignedInWithoutToken && (
            <div>
              <input
                id="current-password"
                name="current-password"
                type="password"
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                className="w-full rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] px-3 py-2 text-sm text-[#1D2D3E] dark:text-[#EAECEE] placeholder-[#556B82] focus:border-[#0070F2] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
              />
            </div>
          )}

          <div>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New password (min 8 characters)"
              className="w-full rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] px-3 py-2 text-sm text-[#1D2D3E] dark:text-[#EAECEE] placeholder-[#556B82] focus:border-[#0070F2] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
            />
          </div>

          <div>
            <input
              id="confirm-password"
              name="confirm-password"
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
              className="w-full rounded-md border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#171C22] px-3 py-2 text-sm text-[#1D2D3E] dark:text-[#EAECEE] placeholder-[#556B82] focus:border-[#0070F2] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
            />
          </div>

          {error && <p className="text-xs text-[#AA0808] dark:text-[#FF7A7A] text-center">{error}</p>}
          {message && <p className="text-xs text-[#188918] dark:text-[#4CD964] text-center">{message}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-md bg-[#0070F2] px-3 py-2 text-sm font-semibold text-white hover:bg-[#0057D2] focus:outline-none disabled:opacity-50 cursor-pointer transition-colors"
          >
            {loading ? 'Updating...' : 'Update Password'}
          </button>
        </form>
      </div>
    </div>
  );
}

