import React, { useEffect, useState } from 'react';
import { User, Branch, CustomRole, sanitizeRoleInputValue } from '../../types';
import {
  resolveUserRoleMeta,
  resolveBranchMeta,
  getEffectiveUser,
  isStrictSuperAdmin,
  isAnyFinanceAssistant,
} from '../../lib/supabase';
import { CANONICAL_FIRM_BRANCH_SEEDS } from '../../lib/branchRegistry';
import {
  UserCheck,
  Building2,
  Mail,
  Key,
  Shield,
  X,
  Check,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  FileBadge,
} from 'lucide-react';

interface EditStaffModalProps {
  user: User;
  roles: CustomRole[];
  branches: Branch[];
  currentUser?: User | null;
  onSave: (updates: Partial<User>) => Promise<{ success: boolean; error?: string; warning?: string }> | { success: boolean; error?: string; warning?: string };
  onClose: () => void;
  onOpenWelcomePackage?: (updatedUser: User) => void;
}

export const EditStaffModal: React.FC<EditStaffModalProps> = ({
  user,
  roles,
  branches,
  currentUser,
  onSave,
  onClose,
  onOpenWelcomePackage,
}) => {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [password, setPassword] = useState('');
  const [oldPassword, setOldPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const initialRoleId = (() => {
    const explicitId = sanitizeRoleInputValue(user.roleId || (user as any).role_id);
    if (explicitId && explicitId !== 'role-advocate' && roles.some((r) => r.id === explicitId)) {
      return explicitId;
    }
    const meta = resolveUserRoleMeta(
      user.role,
      explicitId || undefined,
      user.isSuperAdmin,
      user.email,
      user.roleTitle
    );
    if (roles.some((r) => r.id === meta.roleId)) {
      return meta.roleId;
    }
    return explicitId || roles.find((r) => r.id === 'role-advocate')?.id || 'role-advocate';
  })();
  const [roleId, setRoleId] = useState(initialRoleId);
  const [roleTitle, setRoleTitle] = useState(() => {
    const existing = sanitizeRoleInputValue(user.roleTitle);
    if (existing) return existing;
    const matchedRole = roles.find((r) => r.id === initialRoleId);
    return matchedRole?.name || '';
  });
  const [jobTitle, setJobTitle] = useState(() => {
    return sanitizeRoleInputValue(user.jobTitle || user.job_title) || '';
  });
  const branchOptions = React.useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>();
    (branches || []).forEach((b) => {
      if (b?.id && b?.name) byId.set(b.id, { id: b.id, name: b.name });
    });
    CANONICAL_FIRM_BRANCH_SEEDS.forEach((seed) => {
      if (!byId.has(seed.id)) {
        byId.set(seed.id, { id: seed.id, name: seed.branch_name });
      }
    });
    return Array.from(byId.values());
  }, [branches]);
  const [branchId, setBranchId] = useState(() => {
    const legacyBranchLabel = user.branchName || (user as any).branch_name || (user as any).branch;
    const matched = branchOptions.find((b) => b.id === user.branchId || b.name === legacyBranchLabel);
    return matched?.id || resolveBranchMeta(user.branchId, legacyBranchLabel).id || branchOptions[0]?.id || 'kla-hq';
  });
  const [rollNo, setRollNo] = useState(user.advocateRollNo || '');
  const [mustChangePassword, setMustChangePassword] = useState(user.mustChangePassword ?? false);
  const [canImportMortgagesFlag, setCanImportMortgagesFlag] = useState<boolean>(
    Boolean(user.can_import_mortgages ?? user.canImportMortgages)
  );
  const [isEmployeeFlag, setIsEmployeeFlag] = useState<boolean>(true);
  const resolveInitialApproverFlags = (target: User) => {
    const rawL1 = Boolean(target.isLevel1Approver ?? target.is_level1_approver);
    const rawL2 = Boolean(target.isLevel2Approver ?? target.is_level2_approver);
    const rawFinal = Boolean(target.isFinalApprover ?? target.is_final_approver);
    const explicitCanApprove =
      typeof target.can_approve_leave === 'boolean'
        ? target.can_approve_leave
        : typeof target.canApproveLeave === 'boolean'
        ? target.canApproveLeave
        : undefined;
    if (explicitCanApprove === false) {
      return { l1: false, l2: false, final: false };
    }
    if (explicitCanApprove === true && !rawL1 && !rawL2 && !rawFinal) {
      return { l1: true, l2: true, final: true };
    }
    return { l1: rawL1, l2: rawL2, final: rawFinal };
  };
  const initialApprovers = resolveInitialApproverFlags(user);
  const [isLevel1Approver, setIsLevel1Approver] = useState<boolean>(initialApprovers.l1);
  const [isLevel2Approver, setIsLevel2Approver] = useState<boolean>(initialApprovers.l2);
  const [isFinalApprover, setIsFinalApprover] = useState<boolean>(initialApprovers.final);
  useEffect(() => {
    const nextFlags = resolveInitialApproverFlags(user);
    setIsLevel1Approver(nextFlags.l1);
    setIsLevel2Approver(nextFlags.l2);
    setIsFinalApprover(nextFlags.final);
  }, [
    user.id,
    user.can_approve_leave,
    user.canApproveLeave,
    user.isLevel1Approver,
    user.is_level1_approver,
    user.isLevel2Approver,
    user.is_level2_approver,
    user.isFinalApprover,
    user.is_final_approver,
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  const effectiveActor = getEffectiveUser(currentUser as any);
  const actorIsSuperAdmin = isStrictSuperAdmin(effectiveActor);
  const actorIsFinanceAssistant =
    !actorIsSuperAdmin && isAnyFinanceAssistant(effectiveActor);
  const hideSystemAccessRoleFields = !actorIsSuperAdmin;
  const isPrimaryOwner = user.email?.trim().toLowerCase() === 'infosightug@gmail.com';
  const isSelfTarget = Boolean(
    (effectiveActor?.id && user.id && String(effectiveActor.id) === String(user.id)) ||
      (effectiveActor?.email &&
        user.email &&
        String(effectiveActor.email).trim().toLowerCase() === String(user.email).trim().toLowerCase())
  );
  const selectedRoleObj = roles.find((r) => r.id === roleId);
  const isRoleSuperAdmin = Boolean(selectedRoleObj?.isSuperAdmin || isPrimaryOwner);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !email.trim()) {
      setError('Staff name and email address are required.');
      return;
    }

    const selectedRole = roles.find((r) => r.id === roleId);
    const isCustomRole = roleId.startsWith('role-custom-');
    const trimmedRoleTitle = sanitizeRoleInputValue(roleTitle);
    const roleMeta = resolveUserRoleMeta(
      roleId,
      roleId,
      Boolean(selectedRole?.isSuperAdmin),
      email.trim().toLowerCase(),
      trimmedRoleTitle || selectedRole?.name
    );
    const resolvedRoleId = isCustomRole ? roleId : roleMeta.roleId;
    const resolvedRole = (isCustomRole ? roleId : roleMeta.role) as any;
    const resolvedRoleTitle = trimmedRoleTitle || (isCustomRole
      ? (selectedRole?.name || sanitizeRoleInputValue(user.roleTitle) || roleMeta.roleTitle)
      : roleMeta.roleTitle);
    const resolvedIsSuperAdmin = isCustomRole ? false : roleMeta.isSuperAdmin;
    const resolvedIsBranchAdmin = isCustomRole ? false : roleMeta.isBranchAdmin;

    const selectedBranch = branchOptions.find((b) => b.id === branchId);
    if (!branchId || !selectedBranch) {
      setError('Office / Branch Station is required. Please select a firm branch before saving.');
      return;
    }
    const fallbackUserBranchLabel = user.branchName || (user as any).branch_name || (user as any).branch;
    const resolvedBranchMeta = resolveBranchMeta(selectedBranch.id, selectedBranch.name || fallbackUserBranchLabel);
    const canonicalBranchName = selectedBranch.name || resolvedBranchMeta.name || fallbackUserBranchLabel;
    const cleanJobTitle = sanitizeRoleInputValue(jobTitle);

    const updates: Partial<User> = hideSystemAccessRoleFields
      ? {
          name: name.trim(),
          email: email.trim().toLowerCase(),
          ...(cleanJobTitle
            ? { jobTitle: cleanJobTitle, job_title: cleanJobTitle }
            : sanitizeRoleInputValue(user.jobTitle || user.job_title)
            ? { jobTitle: '', job_title: '' }
            : {}),
          branchId: resolvedBranchMeta.id,
          branchName: canonicalBranchName,
          branch_id: resolvedBranchMeta.id,
          branch_name: canonicalBranchName,
          advocateRollNo: rollNo.trim() || undefined,
          employeeId: user.employeeId || user.employee_id || null,
          employee_id: user.employeeId || user.employee_id || null,
        }
      : {
          name: name.trim(),
          email: email.trim().toLowerCase(),
          roleId: resolvedRoleId,
          role_id: resolvedRoleId,
          role: resolvedRole,
          roleTitle: resolvedRoleTitle,
          role_title: resolvedRoleTitle,
          ...(cleanJobTitle
            ? { jobTitle: cleanJobTitle, job_title: cleanJobTitle }
            : sanitizeRoleInputValue(user.jobTitle || user.job_title)
            ? { jobTitle: '', job_title: '' }
            : {}),
          isSuperAdmin: resolvedIsSuperAdmin,
          isBranchAdmin: resolvedIsBranchAdmin,
          can_import_mortgages: resolvedIsSuperAdmin || isRoleSuperAdmin ? true : canImportMortgagesFlag,
          canImportMortgages: resolvedIsSuperAdmin || isRoleSuperAdmin ? true : canImportMortgagesFlag,
          branchId: resolvedBranchMeta.id,
          branchName: canonicalBranchName,
          branch_id: resolvedBranchMeta.id,
          branch_name: canonicalBranchName,
          advocateRollNo: rollNo.trim() || undefined,
          mustChangePassword,
          isEmployee: isEmployeeFlag,
          is_employee: isEmployeeFlag,
          hasUserAccount: true,
          has_user_account: true,
          isSystemUser: true,
          is_system_user: true,
          employeeId: user.employeeId || user.employee_id || null,
          employee_id: user.employeeId || user.employee_id || null,
          isLevel1Approver,
          is_level1_approver: isLevel1Approver,
          isLevel2Approver,
          is_level2_approver: isLevel2Approver,
          isFinalApprover,
          is_final_approver: isFinalApprover,
          canApproveLeave: Boolean(isLevel1Approver || isLevel2Approver || isFinalApprover),
          can_approve_leave: Boolean(isLevel1Approver || isLevel2Approver || isFinalApprover),
        };

    if (password.trim() !== '') {
      if (password.trim().length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
      updates.password = password.trim();
      if (oldPassword.trim() !== '') {
        (updates as any).oldPassword = oldPassword.trim();
      }
    }

    setError(null);
    setSaveWarning(null);
    setSavedSuccess(false);
    setIsSaving(true);
    try {
      const result = await onSave(updates);
      if (!result || !result.success) {
        setError(result?.error || 'Failed to update staff account in database.');
        return;
      }

      if (result.warning) {
        setSaveWarning(result.warning);
      }
      setSavedSuccess(true);
      closeTimerRef.current = setTimeout(() => {
        if (updates.password && onOpenWelcomePackage) {
          const updatedUserObj: User = {
            ...user,
            ...updates,
            name: name.trim(),
            email: email.trim().toLowerCase(),
            password: password.trim() || user.password,
          };
          onOpenWelcomePackage(updatedUserObj);
        } else {
          onClose();
        }
      }, result.warning ? 1200 : 350);
    } catch (err: any) {
      setError(err?.message || 'Database update failed.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#1D232A] rounded-lg shadow-2xl border border-[#D9DFE6] dark:border-[#2E3742] w-full max-w-lg max-h-[94vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-[#1B2A38] border-b border-[#2B3E50] p-4 sm:p-5 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#0070F2]/20 border border-[#4DB1FF]/30 flex items-center justify-center text-[#4DB1FF] shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-bold">Edit Staff Account</h2>
                {user.isSuperAdmin ? (
                  <span className="text-[10px] font-mono bg-[#0070F2]/20 text-[#4DB1FF] border border-[#4DB1FF]/30 px-2 py-0.5 rounded-[4px] font-bold">
                    Super Admin
                  </span>
                ) : user.role === 'managing_partner' ? (
                  <span className="text-[10px] font-mono bg-amber-500/20 text-amber-300 border border-amber-400/30 px-2 py-0.5 rounded-[4px] font-bold">
                    Managing Partner
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-[#A9B9CA] mt-0.5">
                Update credentials, name, password, and station assignment for {user.name}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-[#A9B9CA] hover:text-white hover:bg-[#24394E] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-6 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {savedSuccess && !saveWarning && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Staff account details saved and synchronized to PocketBase and central database.</span>
            </div>
          )}

          {savedSuccess && saveWarning && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>{saveWarning}</span>
            </div>
          )}

          {/* Full Name */}
          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1">
              Staff Full Name & Title <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Counsel Brenda Kyomugisha"
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:bg-white dark:focus:bg-slate-800"
            />
          </div>

          {/* Email Address */}
          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1">
              Authorised Login Email <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="counsel@firm.ug"
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:bg-white dark:focus:bg-slate-800"
              />
            </div>
          </div>

          {/* Password (Editable / Reset) */}
          <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3.5 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-slate-900 dark:text-amber-200 font-bold flex items-center gap-1.5">
                <Key className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Account Password (Change / Reset)</span>
              </label>
              <span className="text-[10px] text-amber-800 dark:text-amber-300 font-mono tabular-nums">Min. 8 chars</span>
            </div>

            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank to keep current password, or enter new password"
                autoComplete="new-password"
                className="w-full bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700/70 rounded-lg pl-9 pr-10 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-amber-400 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>

            {isSelfTarget && password.trim() !== '' && (
              <div className="pt-1">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Current Password (required by PocketBase to update your own password)
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  placeholder="Enter your current password"
                  autoComplete="current-password"
                  className="w-full bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700/70 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-amber-400 font-mono"
                />
              </div>
            )}

            {!actorIsFinanceAssistant && (
              <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 pt-1">
                <input
                  type="checkbox"
                  checked={mustChangePassword}
                  onChange={(e) => setMustChangePassword(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-slate-900 focus:ring-slate-900"
                />
                <span>Require user to set a new password on their next login</span>
              </label>
            )}
          </div>

          {/* System Access Role (Super Admin only) & Station Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!hideSystemAccessRoleFields && (
              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1">
                  System Access Role
                </label>
                <select
                  disabled={isPrimaryOwner}
                  value={roleId}
                  onChange={(e) => {
                    const nextRoleId = e.target.value;
                    const nextRole = roles.find((r) => r.id === nextRoleId);
                    setRoleId(nextRoleId);
                    if (nextRole?.name) {
                      setRoleTitle(nextRole.name);
                    }
                  }}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100 disabled:opacity-60 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                >
                  {!roles.some((r) => r.id === roleId) && roleId && (
                    <option value={roleId}>
                      {sanitizeRoleInputValue(roleTitle || user.roleTitle) || roleId}
                    </option>
                  )}
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className={hideSystemAccessRoleFields ? 'sm:col-span-2' : ''}>
              <label
                htmlFor="edit-staff-branch-select"
                className="block text-slate-700 dark:text-slate-300 font-bold mb-1"
              >
                Office / Branch Station <span className="text-rose-500">*</span>
              </label>
              <select
                id="edit-staff-branch-select"
                required
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
              >
                {branchOptions.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!hideSystemAccessRoleFields && (
              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1">
                  System Role Display Label
                </label>
                <input
                  type="text"
                  disabled={isPrimaryOwner}
                  value={roleTitle}
                  onChange={(e) => setRoleTitle(e.target.value)}
                  placeholder="e.g. Branch Administrator, Litigation Advocate"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:bg-white dark:focus:bg-slate-800"
                />
              </div>
            )}
            <div className={hideSystemAccessRoleFields ? 'sm:col-span-2' : ''}>
              <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1">
                HR Job Title / Position
              </label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="e.g. Legal Associate, Senior Counsel"
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:bg-white dark:focus:bg-slate-800"
              />
            </div>
          </div>

          {/* Advocate Roll / Bar No */}
          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-bold mb-1 flex items-center justify-between">
              <span>Advocate Roll / Bar No. (Optional)</span>
              <span className="text-[10px] text-slate-400 font-normal">ULS Practicing Roll</span>
            </label>
            <div className="relative">
              <FileBadge className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={rollNo}
                onChange={(e) => setRollNo(e.target.value)}
                placeholder="e.g. ULS/ADV/2026/089"
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:bg-white dark:focus:bg-slate-800 font-mono tabular-nums"
              />
            </div>
          </div>

          {!actorIsFinanceAssistant && (
            <>
              {/* Explicit Feature Permission: Mortgage Bulk Import */}
              <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3.5 rounded-xl space-y-1.5">
                <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                  <Shield className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Special Portfolio Permission</span>
                </div>
                <label className="flex items-start gap-2.5 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 pt-0.5">
                  <input
                    type="checkbox"
                    disabled={isRoleSuperAdmin}
                    checked={isRoleSuperAdmin ? true : canImportMortgagesFlag}
                    onChange={(e) => setCanImportMortgagesFlag(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-600 disabled:opacity-60"
                  />
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 block">
                      Allow Bulk Mortgage Import (<code className="font-mono text-[10px]">can_import_mortgages</code>)
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {isRoleSuperAdmin
                        ? 'Automatically granted to Super Admin (IT Coordinator) accounts.'
                        : 'Explicitly grants this staff member access to bulk Excel mortgage import tools.'}
                    </span>
                  </div>
                </label>
              </div>

              {/* HR Employee & System User Link */}
              <div className="bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-800/60 p-3.5 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200">HR Employee &amp; Directory Link</span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                    has_user_account: true
                  </span>
                </div>
                <label className="flex items-start gap-2.5 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={isEmployeeFlag}
                    onChange={(e) => setIsEmployeeFlag(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                  />
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 block">
                      Linked to HR Employee Directory (<code className="font-mono text-[10px]">is_employee: true</code>, <code className="font-mono text-[10px]">is_system_user: true</code>)
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {user.employeeId || user.employee_id
                        ? `Linked Employee ID: ${user.employeeId || user.employee_id}`
                        : 'Automatically links to the matching HR employees record by ID or email without creating duplicates.'}
                    </span>
                  </div>
                </label>
              </div>

              {/* Leave Approval Eligibility Flags (Independent Booleans) */}
              <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3.5 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200">Leave Approval Authority</span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">Independent roles</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-0.5">
                  <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                    <input
                      type="checkbox"
                      checked={isLevel1Approver}
                      onChange={(e) => setIsLevel1Approver(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                    />
                    <span className="font-semibold">Level 1 Approver</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                    <input
                      type="checkbox"
                      checked={isLevel2Approver}
                      onChange={(e) => setIsLevel2Approver(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600"
                    />
                    <span className="font-semibold">Level 2 Approver</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2">
                    <input
                      type="checkbox"
                      checked={isFinalApprover}
                      onChange={(e) => setIsFinalApprover(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-600"
                    />
                    <span className="font-semibold">Final Approver</span>
                  </label>
                </div>
              </div>
            </>
          )}

          {/* Footer Buttons */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={isSaving}
              className="px-4 py-2 bg-slate-900 dark:bg-amber-500 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-60 text-white dark:text-slate-950 rounded-xl text-xs font-semibold shadow-xs transition-colors flex items-center gap-1.5"
            >
              {isSaving ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-white/40 dark:border-slate-950/40 border-t-white dark:border-t-slate-950 rounded-full animate-spin" />
                  <span>Saving &amp; Syncing...</span>
                </>
              ) : (
                <span>Save Changes &amp; Sync</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
