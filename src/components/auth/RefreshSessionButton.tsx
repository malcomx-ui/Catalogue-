import React, { useState } from 'react';
import { pb, formatPocketBaseError } from '../../lib/pocketbase';
import { resolveUserRoleMeta, resolveBranchMeta, cacheUserProfile, mapRowToUser } from '../../lib/supabase';
import { resolveRoleDisplayTitle } from '../../types';
import { useApp } from '../../context/AppContext';
import { RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';

export interface RefreshSessionButtonProps {
  compact?: boolean;
  autoReload?: boolean;
  onRefreshComplete?: (role: string) => void;
  className?: string;
}

export default function RefreshSessionButton({
  compact = false,
  autoReload = false,
  onRefreshComplete,
  className = '',
}: RefreshSessionButtonProps) {
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState<boolean | null>(null);
  const { currentUser, setCurrentUser, refreshStaffFromSupabase } = useApp();

  const handleRefresh = async () => {
    setLoading(true);
    setMessage(null);
    setIsSuccess(null);

    try {
      let record: any = null;
      if (pb.authStore.isValid) {
        const refreshed = await pb.collection('users').authRefresh();
        record = refreshed?.record || pb.authStore.record;
      } else if (currentUser?.id) {
        record = await pb.collection('users').getOne(currentUser.id).catch(() => null);
      }

      if (!record) {
        throw new Error('No active PocketBase session. Please sign in again.');
      }

      const mapped = mapRowToUser(record);
      const roleDisplay = resolveRoleDisplayTitle(mapped.role, mapped.roleTitle, mapped.roleId, 'Firm Staff');
      setMessage(`Session refreshed successfully! Latest role: ${roleDisplay}`);
      setIsSuccess(true);

      const meta = resolveUserRoleMeta(
        mapped.role,
        mapped.roleId,
        mapped.isSuperAdmin,
        mapped.email
      );
      const branchMeta = resolveBranchMeta(mapped.branchId, mapped.branchName);

      const updatedUser = {
        ...currentUser,
        ...mapped,
        role: meta.role as any,
        roleId: meta.roleId,
        roleTitle: meta.isCustom ? (mapped.roleTitle || meta.roleTitle) : meta.roleTitle,
        branchId: branchMeta.id,
        branchName: branchMeta.name,
        isSuperAdmin: meta.isSuperAdmin,
        isBranchAdmin: meta.isBranchAdmin,
      };

      cacheUserProfile(updatedUser);
      setCurrentUser(updatedUser);

      if (refreshStaffFromSupabase) {
        refreshStaffFromSupabase().catch(() => {});
      }

      if (onRefreshComplete) {
        onRefreshComplete(roleDisplay);
      }

      if (autoReload) {
        setTimeout(() => {
          window.location.reload();
        }, 800);
      }
    } catch (err: any) {
      setMessage(`Failed to refresh session: ${formatPocketBaseError(err, 'Unknown error')}`);
      setIsSuccess(false);
    } finally {
      setLoading(false);
    }
  };

  if (compact) {
    return (
      <div className={`space-y-1.5 ${className}`}>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800/60 transition-colors disabled:opacity-50"
          title="Force re-validate token and pull latest PocketBase user metadata"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-indigo-600 dark:text-indigo-400' : 'text-indigo-500 dark:text-indigo-400'}`} />
          <span>{loading ? 'Refreshing...' : 'Refresh Session'}</span>
        </button>
        {message && (
          <div className={`text-[10px] px-2 py-1 rounded flex items-center gap-1 leading-tight ${
            isSuccess ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60'
          }`}>
            {isSuccess ? <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" /> : <AlertCircle className="w-3 h-3 text-rose-500 shrink-0" />}
            <span className="truncate">{message}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`p-4 bg-white dark:bg-slate-900 rounded-2xl shadow-xs max-w-sm border border-slate-200/80 dark:border-slate-800 ${className}`}>
      <button
        onClick={handleRefresh}
        disabled={loading}
        className="w-full bg-[#0070F2] text-white rounded-md px-4 py-2 text-sm font-semibold hover:bg-[#0057D2] disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
      >
        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        <span>{loading ? 'Refreshing Session...' : 'Refresh User Session'}</span>
      </button>
      {message && (
        <p className={`text-xs mt-2.5 flex items-center gap-1.5 ${
          isSuccess ? 'text-emerald-700 dark:text-emerald-300 font-medium' : 'text-rose-600 dark:text-rose-400'
        }`}>
          {isSuccess ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
          <span>{message}</span>
        </p>
      )}
    </div>
  );
}
