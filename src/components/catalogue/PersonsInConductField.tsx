import React from 'react';
import { User, UserPlus, Trash2, ShieldCheck, Users, Building2 } from 'lucide-react';
import { BranchStaffMember, resolveRoleDisplayTitle } from '../../types';

interface PersonsInConductFieldProps {
  persons: string[];
  onChange: (persons: string[]) => void;
  staffOptions?: BranchStaffMember[];
  idPrefix?: string;
}

export const PersonsInConductField: React.FC<PersonsInConductFieldProps> = ({
  persons,
  onChange,
  staffOptions = [],
  idPrefix = 'person',
}) => {
  const list = persons.length > 0 ? persons : [''];

  const handleUpdate = (index: number, value: string) => {
    if (value.includes(',') || value.includes(';')) {
      const parts = value
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 1) {
        const next = [...list];
        next.splice(index, 1, ...parts);
        onChange(next);
        return;
      }
    }

    const next = [...list];
    next[index] = value;
    onChange(next);
  };

  const handleAdd = () => {
    onChange([...list, '']);
  };

  const handleRemove = (index: number) => {
    if (list.length <= 1) {
      onChange(['']);
      return;
    }
    const next = list.filter((_, i) => i !== index);
    onChange(next);
  };

  const handleAddSuggested = (name: string) => {
    if (list.length === 1 && !list[0].trim()) {
      onChange([name]);
      return;
    }
    if (!list.includes(name)) {
      onChange([...list, name]);
    }
  };

  // Filter staff to legal personnel
  const lawyerStaff = staffOptions.filter(
    (s) =>
      s.role === 'partner' ||
      s.role === 'team_lead' ||
      s.role === 'lawyer' ||
      (s.roleTitle || '').toLowerCase().includes('advocate') ||
      (s.roleTitle || '').toLowerCase().includes('partner') ||
      (s.roleTitle || '').toLowerCase().includes('counsel')
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className="block font-medium text-slate-700 dark:text-slate-300 text-xs sm:text-sm flex items-center gap-1.5">
          <Users className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span>Person(s) in conduct</span>
          <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
            ({list.filter((p) => p.trim()).length || 1} assigned)
          </span>
        </label>

        <button
          type="button"
          onClick={handleAdd}
          className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:text-blue-800 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/60 px-2.5 py-1 rounded-lg transition-colors border border-blue-200 dark:border-blue-800/60 shadow-2xs cursor-pointer"
        >
          <UserPlus className="w-3.5 h-3.5" />
          <span>+ Add another advocate</span>
        </button>
      </div>

      <div className="space-y-2">
        {list.map((person, idx) => {
          const isLead = idx === 0;
          const roleLabel = isLead
            ? '1. Lead Advocate / Counsel'
            : idx === 1
            ? '2. Co-Counsel / Associate'
            : idx === 2
            ? '3. Assisting Advocate / Pupil'
            : `${idx + 1}. Assisting Advocate`;

          const datalistId = `${idPrefix}-staff-list-${idx}`;

          return (
            <div
              key={idx}
              className={`p-2.5 rounded-xl border transition-all ${
                isLead
                  ? 'bg-blue-50/40 dark:bg-blue-950/25 border-blue-200 dark:border-blue-800/60'
                  : 'bg-slate-50/70 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <User className={`w-3.5 h-3.5 ${isLead ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'}`} />
                  <span>{roleLabel}</span>
                  {isLead && (
                    <span className="text-[10px] bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-300 font-semibold px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-800 flex items-center gap-0.5">
                      <ShieldCheck className="w-2.5 h-2.5" />
                      Lead
                    </span>
                  )}
                </div>

                {list.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemove(idx)}
                    title="Remove this advocate"
                    className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="relative">
                <input
                  id={`${idPrefix}-${idx}`}
                  type="text"
                  list={datalistId}
                  value={person}
                  onChange={(e) => handleUpdate(idx, e.target.value)}
                  placeholder={
                    isLead
                      ? 'Select or type Lead Counsel / Advocate...'
                      : 'Select or type Associate / Assisting Advocate...'
                  }
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 font-medium"
                />

                <datalist id={datalistId}>
                  {(lawyerStaff.length > 0 ? lawyerStaff : staffOptions).map((staff) => (
                    <option
                      key={staff.id}
                      value={`${staff.name}${staff.advocateRollNo ? ` (${staff.advocateRollNo})` : ''}`}
                    >
                      {resolveRoleDisplayTitle(staff.role, staff.roleTitle)} {staff.branchName ? `· ${staff.branchName}` : ''}
                    </option>
                  ))}
                </datalist>
              </div>
            </div>
          );
        })}
      </div>

      {/* Quick suggest from branch lawyers if available */}
      {(lawyerStaff.length > 0 || staffOptions.length > 0) && (
        <div className="pt-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mb-1 flex items-center justify-between">
            <span>Quick add from branch counsel:</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(lawyerStaff.length > 0 ? lawyerStaff : staffOptions).map((staff) => {
              const isAssigned = list.some(
                (p) => p.trim() && (p.includes(staff.name) || staff.name.includes(p.trim()))
              );
              return (
                <button
                  key={staff.id}
                  type="button"
                  disabled={isAssigned}
                  onClick={() => handleAddSuggested(staff.name)}
                  className={`text-[11px] px-2.5 py-1 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                    isAssigned
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-700 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:text-blue-700 dark:hover:text-blue-300 hover:border-blue-300'
                  }`}
                >
                  <span className="font-semibold">{staff.name}</span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">
                    ({resolveRoleDisplayTitle(staff.role, staff.roleTitle)})
                  </span>
                  {staff.branchName && (
                    <span className="text-[9px] inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400">
                      <Building2 className="w-2.5 h-2.5" />
                      {staff.branchName.split(' ')[0]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        You can assign two, three, or more advocates to this matter. The first advocate is designated as Lead Counsel.
      </p>
    </div>
  );
};

export default PersonsInConductField;
