import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  User,
  UserPlus,
  Trash2,
  ShieldCheck,
  Users,
  Building2,
  ChevronDown,
  Search,
  Check,
  X,
  AlertCircle,
  ListChecks,
} from 'lucide-react';
import { BranchStaffMember, resolveRoleDisplayTitle } from '../../types';
import { useApp } from '../../context/AppContext';
import {
  UnifiedStaffMember,
  loadUnifiedDirectory,
  readCachedUnifiedDirectory,
} from '../../lib/staffDirectory';
import { STAFF_EMPLOYEES_UPDATED_EVENT } from '../../lib/staffEmployeeLink';

export interface PersonInConductSelection {
  persons: string[];
  personIds: (string | null)[];
  primaryName: string;
  primaryEmployeeId: string | null;
}

interface EmployeeOption {
  /** Primary canonical ID (PocketBase employees record ID when available, else user/staff ID) */
  id: string;
  employeeId: string | null;
  userId: string | null;
  fullName: string;
  roleTitle: string;
  branchId: string;
  branchName: string;
  email: string;
  advocateRollNo: string;
  isActive: boolean;
}

interface PersonsInConductFieldProps {
  persons: string[];
  personIds?: (string | null | undefined)[];
  onChange: (persons: string[], personIds?: (string | null)[]) => void;
  onSelectionChange?: (selection: PersonInConductSelection) => void;
  staffOptions?: BranchStaffMember[];
  preferredBranchId?: string;
  preferredBranchName?: string;
  idPrefix?: string;
}

function normalizeText(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripAdvocatePrefix(name: string): string {
  return normalizeText(name).replace(/^(adv\.?|advocate|counsel|mr\.?|ms\.?|mrs\.?|dr\.?)\s+/i, '');
}

function isInactiveStatus(status?: string | null, isSuspended?: boolean): boolean {
  if (isSuspended) return true;
  const s = normalizeText(status);
  return s === 'terminated' || s === 'exited' || s === 'inactive' || s === 'suspended' || s === 'resigned';
}

function buildDeduplicatedEmployeeOptions(
  unified: UnifiedStaffMember[],
  fallbackStaff: BranchStaffMember[],
  fallbackUsers: any[]
): EmployeeOption[] {
  const optionsList: EmployeeOption[] = [];
  const indexByEmployeeId = new Map<string, number>();
  const indexByUserId = new Map<string, number>();
  const indexByEmail = new Map<string, number>();
  const indexByName = new Map<string, number>();
  const indexByStrippedName = new Map<string, number>();

  const indexOption = (idx: number, opt: EmployeeOption) => {
    const empIdKey = opt.employeeId ? normalizeText(opt.employeeId) : '';
    const userIdKey = opt.userId ? normalizeText(opt.userId) : '';
    const emailKey = opt.email ? normalizeText(opt.email) : '';
    const nameKey = normalizeText(opt.fullName);
    const strippedKey = stripAdvocatePrefix(opt.fullName);

    if (empIdKey && !indexByEmployeeId.has(empIdKey)) indexByEmployeeId.set(empIdKey, idx);
    if (userIdKey && !indexByUserId.has(userIdKey)) indexByUserId.set(userIdKey, idx);
    if (emailKey && !indexByEmail.has(emailKey)) indexByEmail.set(emailKey, idx);
    if (nameKey && !indexByName.has(nameKey)) indexByName.set(nameKey, idx);
    if (strippedKey && !indexByStrippedName.has(strippedKey)) indexByStrippedName.set(strippedKey, idx);
  };

  const registerOption = (opt: EmployeeOption) => {
    const cleanName = opt.fullName.trim();
    if (!cleanName) return;

    const empIdKey = opt.employeeId ? normalizeText(opt.employeeId) : '';
    const userIdKey = opt.userId ? normalizeText(opt.userId) : '';
    const emailKey = opt.email ? normalizeText(opt.email) : '';
    const nameKey = normalizeText(cleanName);
    const strippedKey = stripAdvocatePrefix(cleanName);

    const existingIdx =
      (empIdKey ? indexByEmployeeId.get(empIdKey) : undefined) ??
      (userIdKey ? indexByUserId.get(userIdKey) : undefined) ??
      (emailKey ? indexByEmail.get(emailKey) : undefined) ??
      (nameKey ? indexByName.get(nameKey) : undefined) ??
      (strippedKey ? indexByStrippedName.get(strippedKey) : undefined);

    if (existingIdx !== undefined) {
      const target = optionsList[existingIdx];
      if (!target.employeeId && opt.employeeId) {
        target.employeeId = opt.employeeId;
        target.id = opt.employeeId;
      }
      if (!target.userId && opt.userId) {
        target.userId = opt.userId;
      }
      if (!target.email && opt.email) {
        target.email = opt.email;
      }
      if (!target.branchId && opt.branchId) {
        target.branchId = opt.branchId;
      }
      if (!target.branchName && opt.branchName) {
        target.branchName = opt.branchName;
      }
      if (!target.advocateRollNo && opt.advocateRollNo) {
        target.advocateRollNo = opt.advocateRollNo;
      }
      if ((!target.roleTitle || target.roleTitle === 'Firm Staff') && opt.roleTitle) {
        target.roleTitle = opt.roleTitle;
      }
      if (!target.isActive && opt.isActive) {
        target.isActive = true;
      }
      indexOption(existingIdx, target);
      return;
    }

    const nextIdx = optionsList.length;
    const entry: EmployeeOption = { ...opt, fullName: cleanName };
    optionsList.push(entry);
    indexOption(nextIdx, entry);
  };

  // 1. Primary source: unified deduplicated directory (PocketBase employees + linked users)
  unified.forEach((m) => {
    const canonicalId = String(m.employeeId || m.id || m.userId || '').trim();
    const roleLabel =
      String(m.jobTitle || '').trim() ||
      resolveRoleDisplayTitle(m.role, m.roleTitle) ||
      'Firm Staff';

    registerOption({
      id: canonicalId || normalizeText(m.fullName),
      employeeId: m.employeeId ? String(m.employeeId).trim() : null,
      userId: m.userId ? String(m.userId).trim() : null,
      fullName: m.fullName || '',
      roleTitle: roleLabel,
      branchId: m.branchId || '',
      branchName: m.branchName || m.branch || '',
      email: m.email || '',
      advocateRollNo: m.advocateRollNo || '',
      isActive: !isInactiveStatus(m.status, m.isSuspended),
    });
  });

  // 2. Always merge fallback AppContext users + branch staff so directory never collapses to 1 user
  // when PocketBase `users` listRule restricts visibility to self.
  fallbackUsers.forEach((u: any) => {
    const fullName = String(u?.full_name || u?.name || '').trim();
    if (!fullName) return;
    const empId = String(u?.employeeId || u?.employee_id || '').trim() || null;
    const userId = String(u?.userId || u?.user_id || u?.id || '').trim() || null;
    registerOption({
      id: empId || userId || normalizeText(fullName),
      employeeId: empId,
      userId,
      fullName,
      roleTitle: resolveRoleDisplayTitle(u?.role, u?.roleTitle || u?.job_title),
      branchId: String(u?.branchId || u?.branch_id || ''),
      branchName: String(u?.branchName || u?.branch_name || u?.branch || ''),
      email: String(u?.email || ''),
      advocateRollNo: String(u?.advocateRollNo || u?.advocate_roll_no || ''),
      isActive: !isInactiveStatus(u?.status, Boolean(u?.isSuspended || u?.is_suspended)),
    });
  });

  fallbackStaff.forEach((s) => {
    const fullName = String(s?.name || '').trim();
    if (!fullName) return;
    const empId = String(s?.employeeId || s?.id || '').trim() || null;
    registerOption({
      id: empId || normalizeText(fullName),
      employeeId: empId,
      userId: null,
      fullName,
      roleTitle: resolveRoleDisplayTitle(s?.role, s?.roleTitle),
      branchId: String(s?.branchId || ''),
      branchName: String(s?.branchName || ''),
      email: String(s?.email || ''),
      advocateRollNo: String(s?.advocateRollNo || ''),
      isActive: true,
    });
  });

  return optionsList.sort((a, b) =>
    a.fullName.localeCompare(b.fullName, undefined, { sensitivity: 'base' })
  );
}

function findMatchingEmployee(
  options: EmployeeOption[],
  name?: string | null,
  id?: string | null
): EmployeeOption | null {
  const cleanId = String(id || '').trim();
  if (cleanId) {
    const byId = options.find(
      (opt) =>
        (opt.employeeId && opt.employeeId === cleanId) ||
        opt.id === cleanId ||
        (opt.userId && opt.userId === cleanId)
    );
    if (byId) return byId;
  }

  const normName = normalizeText(name);
  if (!normName) return null;

  // Exact full_name match
  const byExactName = options.find((opt) => normalizeText(opt.fullName) === normName);
  if (byExactName) return byExactName;

  // Email match
  const byEmail = options.find((opt) => opt.email && normalizeText(opt.email) === normName);
  if (byEmail) return byEmail;

  // Prefix-stripped exact match (e.g., "Adv. Jane Doe" <-> "Jane Doe") only if unique
  const strippedTarget = stripAdvocatePrefix(normName);
  if (strippedTarget) {
    const strippedMatches = options.filter(
      (opt) => stripAdvocatePrefix(opt.fullName) === strippedTarget
    );
    if (strippedMatches.length === 1) {
      return strippedMatches[0];
    }
  }

  return null;
}

function scoreEmployeeMatch(opt: EmployeeOption, query: string): number {
  const q = normalizeText(query);
  if (!q) return 1;

  const fullName = normalizeText(opt.fullName);
  const words = fullName.split(' ').filter(Boolean);

  // Tier 1: Full name starts with typed characters
  if (fullName.startsWith(q)) return 100;

  // Tier 2: Any individual name word (first, middle, surname) starts with typed characters
  if (words.some((w) => w.startsWith(q))) return 80;

  // Tier 3: Substring match inside full name
  if (fullName.includes(q)) return 60;

  // Tier 4: Match on role, branch, roll number, or email
  const secondary = normalizeText(
    `${opt.roleTitle} ${opt.branchName} ${opt.advocateRollNo} ${opt.email}`
  );
  if (secondary.includes(q)) return 30;

  return 0;
}

interface EmployeeComboboxProps {
  inputId: string;
  selectedOption: EmployeeOption | null;
  legacyDisplayName: string;
  options: EmployeeOption[];
  otherSelectedIds: Set<string>;
  preferredBranchId?: string;
  preferredBranchName?: string;
  placeholder?: string;
  autoOpenNonce?: number;
  onSelect: (option: EmployeeOption | null) => void;
  onAppendOption?: (option: EmployeeOption) => void;
}

const EmployeeCombobox: React.FC<EmployeeComboboxProps> = ({
  inputId,
  selectedOption,
  legacyDisplayName,
  options,
  otherSelectedIds,
  preferredBranchId,
  preferredBranchName,
  placeholder = 'Select or type employee name...',
  autoOpenNonce,
  onSelect,
  onAppendOption,
}) => {
  const displayValue = selectedOption ? selectedOption.fullName : legacyDisplayName;

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState(displayValue);
  const [isFiltering, setIsFiltering] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [rejectedHint, setRejectedHint] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const lastAutoOpenRef = useRef<number | undefined>(undefined);

  // Sync displayed value when external selection changes while closed
  useEffect(() => {
    if (!isOpen) {
      setQuery(displayValue);
      setIsFiltering(false);
    }
  }, [displayValue, isOpen]);

  // Auto-focus & open dropdown when a new slot is appended via "+ Add another"
  useEffect(() => {
    if (autoOpenNonce && autoOpenNonce !== lastAutoOpenRef.current) {
      lastAutoOpenRef.current = autoOpenNonce;
      setIsOpen(true);
      setIsFiltering(false);
      setHighlightedIndex(0);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [autoOpenNonce]);

  const filteredOptions = useMemo(() => {
    const activeQuery = isFiltering ? query.trim() : '';
    const prefBranchIdNorm = normalizeText(preferredBranchId);
    const prefBranchNameNorm = normalizeText(preferredBranchName);

    const scored = options
      .filter((opt) => {
        // Keep active staff, plus keep the currently selected option visible even if archived
        if (opt.isActive) return true;
        return selectedOption && opt.id === selectedOption.id;
      })
      .map((opt) => {
        const score = activeQuery ? scoreEmployeeMatch(opt, activeQuery) : 1;
        const isPreferredBranch =
          (prefBranchIdNorm && normalizeText(opt.branchId) === prefBranchIdNorm) ||
          (prefBranchNameNorm && normalizeText(opt.branchName) === prefBranchNameNorm);
        return { opt, score, isPreferredBranch };
      })
      .filter((item) => item.score > 0);

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (activeQuery === '' && a.isPreferredBranch !== b.isPreferredBranch) {
        return a.isPreferredBranch ? -1 : 1;
      }
      return a.opt.fullName.localeCompare(b.opt.fullName, undefined, { sensitivity: 'base' });
    });

    return scored.map((item) => item.opt);
  }, [options, query, isFiltering, selectedOption, preferredBranchId, preferredBranchName]);

  useEffect(() => {
    if (!isOpen) return;
    setHighlightedIndex((prev) => {
      if (filteredOptions.length === 0) return -1;
      if (prev < 0 || prev >= filteredOptions.length) return 0;
      return prev;
    });
  }, [filteredOptions.length, isOpen]);

  // Keep highlighted option scrolled into view during keyboard navigation
  useEffect(() => {
    if (!isOpen || highlightedIndex < 0 || !listRef.current) return;
    const activeEl = listRef.current.children[highlightedIndex] as HTMLElement | undefined;
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightedIndex, isOpen]);

  const commitCloseWithoutSelection = useCallback(() => {
    const trimmed = query.trim();
    if (isFiltering) {
      if (!trimmed) {
        // User intentionally cleared the input
        onSelect(null);
        setQuery('');
        setRejectedHint(false);
      } else {
        // Only accept if the typed text is an exact match to a real employee's canonical name
        const exact = options.find(
          (opt) => opt.isActive && normalizeText(opt.fullName) === normalizeText(trimmed)
        );
        if (exact) {
          onSelect(exact);
          setQuery(exact.fullName);
          setRejectedHint(false);
        } else {
          // Reject arbitrary free-text typo and revert cleanly to last valid value
          setQuery(displayValue);
          if (normalizeText(trimmed) !== normalizeText(displayValue)) {
            setRejectedHint(true);
            window.setTimeout(() => setRejectedHint(false), 3000);
          }
        }
      }
    } else {
      setQuery(displayValue);
    }
    setIsFiltering(false);
    setIsOpen(false);
  }, [query, isFiltering, options, displayValue, onSelect]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        commitCloseWithoutSelection();
      }
    };
    document.addEventListener('mousedown', handleOutsideMouseDown);
    return () => document.removeEventListener('mousedown', handleOutsideMouseDown);
  }, [isOpen, commitCloseWithoutSelection]);

  const handleSelectOption = (option: EmployeeOption) => {
    onSelect(option);
    setQuery(option.fullName);
    setIsFiltering(false);
    setRejectedHint(false);
    setIsOpen(false);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(null);
    setQuery('');
    setIsFiltering(true);
    setRejectedHint(false);
    setIsOpen(true);
    setHighlightedIndex(0);
    inputRef.current?.focus();
  };

  const handleInputFocus = () => {
    setIsOpen(true);
    setIsFiltering(false);
    setHighlightedIndex(0);
    // Select existing text on focus so typing the first characters of another name works immediately
    window.requestAnimationFrame(() => {
      inputRef.current?.select();
    });
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);
    setIsFiltering(true);
    setRejectedHint(false);
    setIsOpen(true);
    setHighlightedIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setHighlightedIndex(0);
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setHighlightedIndex(Math.max(0, filteredOptions.length - 1));
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev <= 0 ? filteredOptions.length - 1 : prev - 1));
      }
      return;
    }

    if (e.key === 'Enter') {
      if (isOpen) {
        e.preventDefault();
        const target =
          highlightedIndex >= 0 && highlightedIndex < filteredOptions.length
            ? filteredOptions[highlightedIndex]
            : filteredOptions.length === 1
            ? filteredOptions[0]
            : null;
        if (target) {
          handleSelectOption(target);
        }
      }
      return;
    }

    if (e.key === 'Escape') {
      if (isOpen) {
        e.preventDefault();
        setQuery(displayValue);
        setIsFiltering(false);
        setRejectedHint(false);
        setIsOpen(false);
      }
      return;
    }

    if (e.key === 'Tab' && isOpen) {
      commitCloseWithoutSelection();
    }
  };

  const listboxId = `${inputId}-listbox`;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 pointer-events-none" />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            isOpen && highlightedIndex >= 0 && filteredOptions[highlightedIndex]
              ? `${inputId}-opt-${highlightedIndex}`
              : undefined
          }
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder={placeholder}
          onFocus={handleInputFocus}
          onClick={() => {
            if (!isOpen) {
              setIsOpen(true);
              setIsFiltering(false);
              setHighlightedIndex(0);
            }
          }}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg pl-8 pr-14 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 font-medium transition-colors"
        />

        <div className="absolute right-1.5 flex items-center gap-0.5">
          {(query || displayValue) && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={handleClear}
              title="Clear selection"
              aria-label="Clear selected employee"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => {
              e.preventDefault();
              if (isOpen) {
                commitCloseWithoutSelection();
              } else {
                setIsOpen(true);
                setIsFiltering(false);
                setHighlightedIndex(0);
                inputRef.current?.focus();
              }
            }}
            aria-label={isOpen ? 'Close employee list' : 'Open employee list'}
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-150 ${isOpen ? 'rotate-180 text-blue-600 dark:text-blue-400' : ''}`}
            />
          </button>
        </div>
      </div>

      {/* Selected context subtitle when closed */}
      {!isOpen && selectedOption && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 px-0.5">
          <span>{selectedOption.roleTitle}</span>
          {selectedOption.branchName && (
            <span className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400">
              <Building2 className="w-2.5 h-2.5" />
              {selectedOption.branchName}
            </span>
          )}
          {selectedOption.advocateRollNo && (
            <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500">
              [{selectedOption.advocateRollNo}]
            </span>
          )}
        </div>
      )}

      {!isOpen && !selectedOption && legacyDisplayName && (
        <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 px-0.5">
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span>Existing record — pick an employee from the dropdown to link an active profile.</span>
        </div>
      )}

      {rejectedHint && (
        <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 px-0.5">
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span>Please select a valid employee from the directory list.</span>
        </div>
      )}

      {/* Dropdown List */}
      {isOpen && (
        <div className="absolute z-50 left-0 right-0 mt-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl overflow-hidden">
          <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-[10px] font-medium text-slate-500 dark:text-slate-400">
            <span>
              {isFiltering && query.trim()
                ? `${filteredOptions.length} matching employee${filteredOptions.length === 1 ? '' : 's'}`
                : `${filteredOptions.length} firm employee${filteredOptions.length === 1 ? '' : 's'} — click to assign or + Add to append`}
            </span>
            <span className="hidden sm:inline text-slate-400">↑↓ Navigate • Enter Select</span>
          </div>

          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            className="max-h-60 overflow-y-auto py-1 divide-y divide-slate-100/70 dark:divide-slate-800/70"
          >
            {filteredOptions.length === 0 ? (
              <li className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                No matching employee found for &ldquo;{query.trim()}&rdquo;. Select an employee from the directory.
              </li>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = Boolean(selectedOption && selectedOption.id === opt.id);
                const isHighlighted = idx === highlightedIndex;
                const isAssignedElsewhere = !isSelected && otherSelectedIds.has(opt.id);

                return (
                  <li
                    key={opt.id}
                    id={`${inputId}-opt-${idx}`}
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onMouseDown={(e) => {
                      // Prevent input blur before click completes
                      e.preventDefault();
                      handleSelectOption(opt);
                    }}
                    className={`px-3 py-2 cursor-pointer transition-colors flex items-center justify-between gap-2 ${
                      isHighlighted
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-950 dark:text-blue-100'
                        : isSelected
                        ? 'bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-slate-100'
                        : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs sm:text-sm font-semibold truncate">
                          {opt.fullName}
                        </span>
                        {opt.advocateRollNo && (
                          <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                            [{opt.advocateRollNo}]
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        <span className="truncate">{opt.roleTitle}</span>
                        {opt.branchName && (
                          <span className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 shrink-0">
                            <Building2 className="w-2.5 h-2.5" />
                            {opt.branchName}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 flex items-center gap-1.5">
                      {!isSelected && !isAssignedElsewhere && onAppendOption && selectedOption && (
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onAppendOption(opt);
                          }}
                          title={`Append ${opt.fullName} as co-counsel`}
                          className="text-[10px] font-semibold px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900 border border-blue-200 dark:border-blue-800/70 transition-colors cursor-pointer"
                        >
                          + Add
                        </button>
                      )}
                      {isAssignedElsewhere && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                          Assigned
                        </span>
                      )}
                      {isSelected && (
                        <Check className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      )}
                    </div>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
};

export const PersonsInConductField: React.FC<PersonsInConductFieldProps> = ({
  persons,
  personIds = [],
  onChange,
  onSelectionChange,
  staffOptions = [],
  preferredBranchId,
  preferredBranchName,
  idPrefix = 'person',
}) => {
  const { availableUsers, branches } = useApp();
  const [unifiedDirectory, setUnifiedDirectory] = useState<UnifiedStaffMember[]>(
    () => readCachedUnifiedDirectory() || []
  );
  const [multiPickerOpen, setMultiPickerOpen] = useState(false);
  const [multiSearch, setMultiSearch] = useState('');
  const [autoOpenTarget, setAutoOpenTarget] = useState<{ index: number; nonce: number } | null>(null);
  const multiPickerRef = useRef<HTMLDivElement>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  useEffect(() => {
    let active = true;
    const syncDirectory = (force = false) => {
      const currentCached = readCachedUnifiedDirectory();
      const shouldForce =
        force ||
        !currentCached ||
        currentCached.length <= 1 ||
        ((availableUsers?.length || 0) > currentCached.length);
      loadUnifiedDirectory({
        reconcile: false,
        forceRefresh: shouldForce,
        fallbackUsers: availableUsers,
      })
        .then((records) => {
          if (active && Array.isArray(records) && records.length > 0) {
            setUnifiedDirectory(records);
          }
        })
        .catch(() => {
          // Keep cached/fallback directory silently
        });
    };

    syncDirectory(false);

    const handleDirectoryUpdated = () => {
      if (active) syncDirectory(true);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleDirectoryUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleDirectoryUpdated);
      }
    };
  }, [availableUsers]);

  // Close multi-select popover on outside click
  useEffect(() => {
    if (!multiPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (multiPickerRef.current && !multiPickerRef.current.contains(e.target as Node)) {
        setMultiPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [multiPickerOpen]);

  const allBranchStaff = useMemo(() => {
    const merged: BranchStaffMember[] = [...staffOptions];
    (branches || []).forEach((b) => {
      if (Array.isArray(b?.staff)) {
        merged.push(...b.staff);
      }
    });
    return merged;
  }, [staffOptions, branches]);

  const employeeOptions = useMemo(
    () => buildDeduplicatedEmployeeOptions(unifiedDirectory, allBranchStaff, availableUsers || []),
    [unifiedDirectory, allBranchStaff, availableUsers]
  );

  const rowCount = Math.max(1, persons.length, personIds.length);
  const rows = useMemo(() => {
    return Array.from({ length: rowCount }, (_, idx) => {
      const rawName = String(persons[idx] || '').trim();
      const rawId = personIds[idx] ? String(personIds[idx]).trim() : null;
      const matched = findMatchingEmployee(employeeOptions, rawName, rawId);
      return {
        rawName,
        rawId,
        matched,
      };
    });
  }, [rowCount, persons, personIds, employeeOptions]);

  const emitChange = useCallback((nextNames: string[], nextIds: (string | null)[]) => {
    const safeNames = nextNames.length > 0 ? nextNames : [''];
    const safeIds = safeNames.map((_, idx) => nextIds[idx] ?? null);
    onChangeRef.current(safeNames, safeIds);

    if (onSelectionChangeRef.current) {
      const validPairs: { name: string; id: string | null }[] = [];
      safeNames.forEach((n, idx) => {
        const clean = n.trim();
        if (clean) {
          validPairs.push({ name: clean, id: safeIds[idx] ?? null });
        }
      });
      onSelectionChangeRef.current({
        persons: safeNames,
        personIds: safeIds,
        primaryName: validPairs[0]?.name || '',
        primaryEmployeeId: validPairs[0]?.id || null,
      });
    }
  }, []);

  const lastSyncedKeyRef = useRef<string>('');

  // When directory resolves existing case name/id into canonical fullName + employeeId, sync silently once
  useEffect(() => {
    if (employeeOptions.length === 0) return;

    let changed = false;
    const nextNames = rows.map((r) => {
      if (r.matched) {
        if (r.rawName !== r.matched.fullName) {
          changed = true;
        }
        return r.matched.fullName;
      }
      return r.rawName;
    });

    const nextIds = rows.map((r) => {
      if (r.matched) {
        const canonicalId = r.matched.employeeId || r.matched.id;
        if (r.rawId !== canonicalId) {
          changed = true;
        }
        return canonicalId;
      }
      return r.rawId;
    });

    if (!changed) {
      lastSyncedKeyRef.current = '';
      return;
    }

    const syncKey = JSON.stringify({ nextNames, nextIds });
    if (lastSyncedKeyRef.current === syncKey) return;
    lastSyncedKeyRef.current = syncKey;
    emitChange(nextNames, nextIds);
  }, [employeeOptions, rows, emitChange]);

  const handleSelectAt = (index: number, option: EmployeeOption | null) => {
    const nextNames = rows.map((r) => (r.matched ? r.matched.fullName : r.rawName));
    const nextIds = rows.map((r) => (r.matched ? r.matched.employeeId || r.matched.id : r.rawId));

    if (option) {
      nextNames[index] = option.fullName;
      nextIds[index] = option.employeeId || option.id;
    } else {
      nextNames[index] = '';
      nextIds[index] = null;
    }

    emitChange(nextNames, nextIds);
  };

  const handleAppendOption = (option: EmployeeOption) => {
    const optId = option.employeeId || option.id;
    const alreadyPresent = rows.some(
      (r) =>
        (r.matched && r.matched.id === option.id) ||
        normalizeText(r.rawName) === normalizeText(option.fullName)
    );
    if (alreadyPresent) return;

    const currentNames = rows.map((r) => (r.matched ? r.matched.fullName : r.rawName));
    const currentIds = rows.map((r) => (r.matched ? r.matched.employeeId || r.matched.id : r.rawId));

    // Fill an empty slot if one exists, otherwise append a new advocate slot
    const emptyIdx = currentNames.findIndex((n) => !n.trim());
    if (emptyIdx >= 0) {
      currentNames[emptyIdx] = option.fullName;
      currentIds[emptyIdx] = optId;
      emitChange(currentNames, currentIds);
    } else {
      emitChange([...currentNames, option.fullName], [...currentIds, optId]);
    }
  };

  const handleToggleMultiOption = (option: EmployeeOption) => {
    const optId = option.employeeId || option.id;
    const existingIdx = rows.findIndex(
      (r) =>
        (r.matched && r.matched.id === option.id) ||
        normalizeText(r.rawName) === normalizeText(option.fullName)
    );

    const currentPairs = rows
      .map((r) => ({
        name: (r.matched ? r.matched.fullName : r.rawName).trim(),
        id: r.matched ? r.matched.employeeId || r.matched.id : r.rawId,
      }))
      .filter((pair) => Boolean(pair.name));

    if (existingIdx >= 0) {
      const targetName = normalizeText(rows[existingIdx].matched?.fullName || rows[existingIdx].rawName);
      const filtered = currentPairs.filter(
        (pair) =>
          pair.id !== optId &&
          normalizeText(pair.name) !== targetName
      );
      if (filtered.length === 0) {
        emitChange([''], [null]);
      } else {
        emitChange(
          filtered.map((p) => p.name),
          filtered.map((p) => p.id)
        );
      }
      return;
    }

    const updated = [...currentPairs, { name: option.fullName, id: optId }];
    emitChange(
      updated.map((p) => p.name),
      updated.map((p) => p.id)
    );
  };

  const handleAdd = () => {
    const currentNames = rows.map((r) => (r.matched ? r.matched.fullName : r.rawName));
    const currentIds = rows.map((r) => (r.matched ? r.matched.employeeId || r.matched.id : r.rawId));
    const existingEmptyIdx = currentNames.findIndex((n) => !n.trim());
    if (existingEmptyIdx >= 0) {
      setAutoOpenTarget({ index: existingEmptyIdx, nonce: Date.now() });
      return;
    }
    const nextIndex = currentNames.length;
    emitChange([...currentNames, ''], [...currentIds, null]);
    setAutoOpenTarget({ index: nextIndex, nonce: Date.now() });
  };

  const handleRemove = (index: number) => {
    if (rows.length <= 1) {
      emitChange([''], [null]);
      return;
    }
    const nextNames = rows
      .filter((_, i) => i !== index)
      .map((r) => (r.matched ? r.matched.fullName : r.rawName));
    const nextIds = rows
      .filter((_, i) => i !== index)
      .map((r) => (r.matched ? r.matched.employeeId || r.matched.id : r.rawId));
    emitChange(nextNames, nextIds);
  };

  const assignedCount = rows.filter((r) => Boolean(r.matched || r.rawName)).length;
  const selectedOptionIdSet = useMemo(() => {
    const set = new Set<string>();
    rows.forEach((r) => {
      if (r.matched) set.add(r.matched.id);
    });
    return set;
  }, [rows]);

  const multiFilteredOptions = useMemo(() => {
    const q = multiSearch.trim();
    const prefBranchIdNorm = normalizeText(preferredBranchId);
    const prefBranchNameNorm = normalizeText(preferredBranchName);

    return employeeOptions
      .filter((opt) => opt.isActive || selectedOptionIdSet.has(opt.id))
      .map((opt) => ({
        opt,
        score: q ? scoreEmployeeMatch(opt, q) : 1,
        isPreferredBranch:
          (prefBranchIdNorm && normalizeText(opt.branchId) === prefBranchIdNorm) ||
          (prefBranchNameNorm && normalizeText(opt.branchName) === prefBranchNameNorm),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (!q && a.isPreferredBranch !== b.isPreferredBranch) {
          return a.isPreferredBranch ? -1 : 1;
        }
        return a.opt.fullName.localeCompare(b.opt.fullName, undefined, { sensitivity: 'base' });
      })
      .map((item) => item.opt);
  }, [employeeOptions, multiSearch, preferredBranchId, preferredBranchName, selectedOptionIdSet]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={`${idPrefix}-0`}
          className="font-medium text-slate-700 dark:text-slate-300 text-xs sm:text-sm flex items-center gap-1.5"
        >
          <Users className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span>Person in Conduct</span>
          <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
            ({assignedCount} assigned)
          </span>
        </label>

        <div className="flex items-center gap-1.5" ref={multiPickerRef}>
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setMultiPickerOpen((prev) => !prev);
                setMultiSearch('');
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-300 bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/50 px-2.5 py-1 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 shadow-2xs cursor-pointer"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Select multiple</span>
            </button>

            {multiPickerOpen && (
              <div className="absolute right-0 mt-1.5 w-80 max-w-[calc(100vw-2rem)] z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden">
                <div className="p-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    <span>Select Advocates in Conduct ({assignedCount})</span>
                    <button
                      type="button"
                      onClick={() => setMultiPickerOpen(false)}
                      className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                  <div className="relative flex items-center">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
                    <input
                      type="text"
                      value={multiSearch}
                      onChange={(e) => setMultiSearch(e.target.value)}
                      placeholder="Filter employees by name, branch, or role..."
                      autoFocus
                      className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>

                <ul className="max-h-60 overflow-y-auto py-1 divide-y divide-slate-100/70 dark:divide-slate-800/70">
                  {multiFilteredOptions.length === 0 ? (
                    <li className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                      No matching employees found.
                    </li>
                  ) : (
                    multiFilteredOptions.map((opt) => {
                      const assignedIndex = rows.findIndex(
                        (r) =>
                          (r.matched && r.matched.id === opt.id) ||
                          normalizeText(r.rawName) === normalizeText(opt.fullName)
                      );
                      const isChecked = assignedIndex >= 0;

                      return (
                        <li
                          key={opt.id}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleToggleMultiOption(opt);
                          }}
                          className={`px-3 py-2 cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                            isChecked
                              ? 'bg-blue-50/70 dark:bg-blue-950/40 text-slate-900 dark:text-slate-100'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/50 text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span
                              className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                                isChecked
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {isChecked && <Check className="w-3 h-3" />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold truncate">{opt.fullName}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {opt.roleTitle}
                                {opt.branchName ? ` · ${opt.branchName}` : ''}
                              </div>
                            </div>
                          </div>
                          {isChecked && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-300 shrink-0">
                              {assignedIndex === 0 ? 'Lead' : `#${assignedIndex + 1}`}
                            </span>
                          )}
                        </li>
                      );
                    })
                  )}
                </ul>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleAdd}
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:text-blue-800 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/60 px-2.5 py-1 rounded-lg transition-colors border border-blue-200 dark:border-blue-800/60 shadow-2xs cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>+ Add another</span>
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {rows.map((row, idx) => {
          const isLead = idx === 0;
          const roleLabel = isLead
            ? '1. Lead Person in Conduct'
            : idx === 1
            ? '2. Co-Counsel / Associate'
            : idx === 2
            ? '3. Assisting Counsel / Staff'
            : `${idx + 1}. Assisting Counsel`;

          const otherSelectedIds = new Set<string>();
          rows.forEach((r, i) => {
            if (i !== idx && r.matched) {
              otherSelectedIds.add(r.matched.id);
            }
          });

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
                  <User
                    className={`w-3.5 h-3.5 ${
                      isLead ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  />
                  <span>{roleLabel}</span>
                  {isLead && (
                    <span className="text-[10px] bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-300 font-semibold px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-800 flex items-center gap-0.5">
                      <ShieldCheck className="w-2.5 h-2.5" />
                      Lead
                    </span>
                  )}
                </div>

                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemove(idx)}
                    title="Remove this person"
                    className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <EmployeeCombobox
                inputId={`${idPrefix}-${idx}`}
                selectedOption={row.matched}
                legacyDisplayName={row.matched ? row.matched.fullName : row.rawName}
                options={employeeOptions}
                otherSelectedIds={otherSelectedIds}
                preferredBranchId={preferredBranchId}
                preferredBranchName={preferredBranchName}
                placeholder="Click to pick or type first letters of an employee's name..."
                autoOpenNonce={autoOpenTarget?.index === idx ? autoOpenTarget.nonce : undefined}
                onSelect={(option) => handleSelectAt(idx, option)}
                onAppendOption={handleAppendOption}
              />
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Pick from the full firm employee directory, click <span className="font-medium">+ Add</span> inside the list, or use <span className="font-medium">Select multiple</span> to assign several advocates. The first person is designated as Lead.
      </p>
    </div>
  );
};

export default PersonsInConductField;
