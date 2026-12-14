import React, { useState, useEffect } from 'react';
import { showCleanMessage } from '../../utils/notification';
import {
  resolveBranchMeta,
  resolveUserRoleMeta,
  getEffectiveUser,
  isStrictSuperAdmin,
} from '../../lib/supabase';
import { CANONICAL_ROLE_TITLES, resolveCanonicalRoleKey } from '../../types';

export interface UserFormProps {
  initialData?: {
    id?: string;
    full_name?: string;
    email?: string;
    roleId?: string;
    role_title?: string;
    roleTitle?: string;
    job_title?: string;
    jobTitle?: string;
    branch_id?: string;
    branch_name?: string;
    branch?: string;
  };
  branches: Array<{ id: string; name: string }>;
  onSave: (userData: any) => Promise<void>;
  onCancel: () => void;
}

export const UserForm: React.FC<UserFormProps> = ({ initialData, branches, onSave, onCancel }) => {
  const defaultBranch =
    branches.find((b) => b.id === initialData?.branch_id) ||
    branches.find((b) => b.id === 'kla-hq') ||
    branches[0];
  const defaultBranchMeta = resolveBranchMeta(
    defaultBranch?.id || initialData?.branch_id || 'kla-hq',
    defaultBranch?.name || initialData?.branch_name || initialData?.branch
  );

  const [fullName, setFullName] = useState(initialData?.full_name || '');
  const [email, setEmail] = useState(initialData?.email || '');
  const [roleId, setRoleId] = useState<string>(
    () => resolveCanonicalRoleKey(initialData?.roleId, initialData?.roleId) || 'branch_admin'
  );
  const [roleTitle, setRoleTitle] = useState<string>(
    () =>
      String(
        initialData?.role_title ||
          initialData?.roleTitle ||
          initialData?.job_title ||
          initialData?.jobTitle ||
          ''
      ).trim()
  );
  const [branchId, setBranchId] = useState(defaultBranchMeta.id);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId || (branches.length > 0 && !branches.some((b) => b.id === branchId))) {
      const nextDefault =
        branches.find((b) => b.id === initialData?.branch_id) ||
        branches.find((b) => b.id === 'kla-hq') ||
        branches[0];
      if (nextDefault?.id) {
        setBranchId(nextDefault.id);
      }
    }
  }, [branches, branchId, initialData?.branch_id]);

  const resolvedRoleMeta = resolveUserRoleMeta(roleId, roleId, undefined, email);
  const isSystemAdmin = resolvedRoleMeta.isSuperAdmin;
  const isFinanceAssistant = resolvedRoleMeta.role === 'admin_finance_assistant';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const selectedBranch =
      branches.find((b) => b.id === branchId) ||
      branches.find((b) => b.id === 'kla-hq') ||
      branches[0];
    const resolvedBranch = resolveBranchMeta(
      selectedBranch?.id || branchId || 'kla-hq',
      selectedBranch?.name
    );

    if (!resolvedBranch.id || !resolvedBranch.name) {
      const msg = 'Active Branch Required: Please select a valid branch station before saving this user.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
      return;
    }

    setLoading(true);

    try {
      const canonicalBranchName = selectedBranch?.name || resolvedBranch.name;
      const roleMeta = resolveUserRoleMeta(roleId, roleId, undefined, email.trim().toLowerCase());
      const actorIsSuperAdmin = isStrictSuperAdmin(getEffectiveUser());
      const trimmedTitle = roleTitle.trim();
      const canonicalRoleTitle = trimmedTitle || roleMeta.roleTitle;
      const payload = {
        ...(initialData?.id ? { id: initialData.id } : {}),
        full_name: fullName.trim(),
        name: fullName.trim(),
        email: email.trim().toLowerCase(),
        ...(actorIsSuperAdmin
          ? {
              roleId: roleMeta.roleId,
              role_id: roleMeta.roleId,
              role: roleMeta.role,
              roleTitle: canonicalRoleTitle,
              role_title: canonicalRoleTitle,
              is_super_admin: roleMeta.isSuperAdmin,
              is_branch_admin: roleMeta.isBranchAdmin,
            }
          : trimmedTitle
          ? {
              roleTitle: trimmedTitle,
              role_title: trimmedTitle,
            }
          : {}),
        // Always assign a valid branch_id & matching branch_name from the mandatory branch selector
        branch_id: resolvedBranch.id,
        branch_name: canonicalBranchName,
        branchId: resolvedBranch.id,
        branchName: canonicalBranchName,
      };

      await onSave(payload);
      showCleanMessage('User profile saved.', 'success');
    } catch (error: any) {
      console.error('Failed to save user:', error);
      const msg = error?.message || 'Failed to save user profile.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs max-w-lg mx-auto">
      <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
        {initialData?.id ? 'Edit User Profile' : 'Create New User'}
      </h2>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-sm">
          {errorMsg}
        </div>
      )}

      {/* Full Name */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Full Name</label>
        <input
          type="text"
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          className="mt-1 block w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 shadow-xs focus:border-blue-500 focus:outline-none"
          placeholder="e.g. John Doe"
        />
      </div>

      {/* Email Address */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Email Address</label>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 block w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 shadow-xs focus:border-blue-500 focus:outline-none"
          placeholder="john@firm.com"
        />
      </div>

      {/* Role Selector */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Administrative Role</label>
        <select
          value={roleId}
          onChange={(e) => setRoleId(e.target.value)}
          className="mt-1 block w-full rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 shadow-xs focus:border-blue-500 focus:outline-none bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
        >
          <option value="super_admin">{CANONICAL_ROLE_TITLES.super_admin} (Technical System Full Access)</option>
          <option value="managing_partner">{CANONICAL_ROLE_TITLES.managing_partner} (Firm-Wide Executive &amp; Approvals)</option>
          <option value="partner">{CANONICAL_ROLE_TITLES.partner} (Firm-Wide Partner Access)</option>
          <option value="branch_admin">{CANONICAL_ROLE_TITLES.branch_admin} (Assigned Branch Operations)</option>
          <option value="team_lead">{CANONICAL_ROLE_TITLES.team_lead} (Regional Litigation Lead)</option>
          <option value="lawyer">{CANONICAL_ROLE_TITLES.lawyer} (Litigation Counsel)</option>
          <option value="clerk">{CANONICAL_ROLE_TITLES.clerk} (Court Filings &amp; Registry)</option>
          <option value="admin_finance_assistant">{CANONICAL_ROLE_TITLES.admin_finance_assistant} (View All, Edit Own Branch)</option>
          <option value="finance_assistant">{CANONICAL_ROLE_TITLES.finance_assistant} (Firm-Wide Finance Approvals)</option>
        </select>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          {isSystemAdmin
            ? 'Grants global control over all branches while assigning a home station branch_id for database integrity.'
            : isFinanceAssistant
            ? 'Allows viewing across all branches while restricting create, edit, and delete operations to the assigned branch.'
            : `Assigns canonical role "${resolvedRoleMeta.role}" (${resolvedRoleMeta.roleTitle}) to the user and linked HR record.`}
        </p>
      </div>

      {/* Canonical Role / Job Title */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Role / Job Title (Optional)</label>
        <input
          type="text"
          value={roleTitle}
          onChange={(e) => setRoleTitle(e.target.value)}
          className="mt-1 block w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 shadow-xs focus:border-blue-500 focus:outline-none"
          placeholder="e.g. Legal Associate"
        />
      </div>

      {/* Mandatory Branch Selector (always active & defaulted so profile branch_id is never null) */}
      <div>
        <label htmlFor="user-form-branch" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Assigned Branch *
        </label>
        <select
          id="user-form-branch"
          name="branch"
          value={branchId}
          onChange={(e) => setBranchId(e.target.value)}
          required
          className="mt-1 block w-full rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 shadow-xs focus:border-blue-500 focus:outline-none bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
        >
          {branches.length === 0 ? (
            <option value="kla-hq">Kampala Central (Head Office)</option>
          ) : (
            branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))
          )}
        </select>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Required home branch station written directly to the PocketBase user profile.
        </p>
      </div>

      {/* Actions */}
      <div className="flex justify-end space-x-3 pt-4 border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={loading}
          className="px-4 py-2 text-sm font-semibold text-white bg-[#0070F2] rounded-md hover:bg-[#0057D2] disabled:opacity-50 transition-colors"
        >
          {loading ? 'Saving...' : 'Save User'}
        </button>
      </div>
    </form>
  );
};

export default UserForm;
