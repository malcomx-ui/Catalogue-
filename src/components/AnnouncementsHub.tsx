import React, { useEffect, useMemo, useState } from 'react';
import {
  Megaphone,
  Plus,
  Pin,
  PinOff,
  Trash2,
  Send,
  X,
  Building2,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Filter,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getEffectiveUser, isUserAdmin } from '../lib/supabase';
import { resolveRoleDisplayTitle } from '../types';
import { isSuperAdminUser } from '../lib/hrSupabase';
import { dedupeBranches } from '../utils/globalSearch';
import { showCleanMessage } from '../utils/notification';
import {
  ANNOUNCEMENT_CATEGORIES,
  deleteAnnouncement,
  fetchAnnouncementsFromSupabase,
  formatAnnouncementTimestamp,
  loadLocalAnnouncements,
  publishAnnouncement,
  subscribeToAnnouncements,
  togglePinAnnouncement,
  type FirmAnnouncement,
  type FirmAnnouncementCategory,
  type FirmAnnouncementPriority,
} from '../lib/announcementsStore';

export interface AnnouncementsHubProps {
  searchQuery?: string;
}

type FeedFilterTab = 'all' | 'pinned' | 'urgent';

function getInitials(name?: string | null): string {
  const parts = String(name || 'MK')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return (parts[0] || 'MK').slice(0, 2).toUpperCase();
}

export const AnnouncementsHub: React.FC<AnnouncementsHubProps> = ({ searchQuery = '' }) => {
  const { currentUser, branches } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const canModerateAll = useMemo(
    () => isUserAdmin(effectiveUser) || isSuperAdminUser(effectiveUser),
    [effectiveUser]
  );

  const [announcements, setAnnouncements] = useState<FirmAnnouncement[]>(() =>
    loadLocalAnnouncements()
  );
  const [composerOpen, setComposerOpen] = useState<boolean>(true);
  const [filterTab, setFilterTab] = useState<FeedFilterTab>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Compose form state
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<FirmAnnouncementCategory>('Practice Directive');
  const [priority, setPriority] = useState<FirmAnnouncementPriority>('Normal');
  const [branchScope, setBranchScope] = useState<string>('All Branches');
  const [pinned, setPinned] = useState<boolean>(false);
  const [body, setBody] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToAnnouncements((next) => {
      if (active) setAnnouncements(next);
    });
    fetchAnnouncementsFromSupabase().then((items) => {
      if (active) setAnnouncements(items);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const branchScopeOptions = useMemo(() => {
    const deduped = dedupeBranches(branches || []).map(({ primary }) => primary.name);
    const fallback = [
      'Kampala Central (Head Office)',
      'Fort Portal Branch',
      'Mbarara Branch',
      'Masaka Branch',
      'Jinja Branch',
      'Masindi Branch',
      'Gulu Branch',
    ];
    const list = deduped.length > 0 ? deduped : fallback;
    return ['All Branches', ...Array.from(new Set(list))];
  }, [branches]);

  const filteredAnnouncements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return announcements.filter((item) => {
      if (filterTab === 'pinned' && !item.pinned) return false;
      if (filterTab === 'urgent' && item.priority !== 'Urgent') return false;
      if (selectedCategory !== 'All' && item.category !== selectedCategory) return false;
      if (q) {
        const haystack = [
          item.title,
          item.body,
          item.category,
          item.issuer,
          item.issuerRole,
          item.branchScope,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [announcements, filterTab, selectedCategory, searchQuery]);

  const stats = useMemo(() => {
    const total = announcements.length;
    const pinnedCount = announcements.filter((a) => a.pinned).length;
    const urgentCount = announcements.filter((a) => a.priority === 'Urgent').length;
    return { total, pinnedCount, urgentCount };
  }, [announcements]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError('Please enter a clear headline for the announcement.');
      return;
    }
    if (!body.trim()) {
      setFormError('Please enter the announcement details for staff.');
      return;
    }

    setIsSubmitting(true);
    try {
      await publishAnnouncement({
        title: title.trim(),
        body: body.trim(),
        category,
        priority,
        pinned,
        branchScope,
        issuer: effectiveUser?.name || 'Firm Staff',
        issuerEmail: effectiveUser?.email,
        issuerRole: resolveRoleDisplayTitle(
          effectiveUser?.role,
          effectiveUser?.roleTitle,
          effectiveUser?.roleId,
          'Firm Staff'
        ),
      });

      setTitle('');
      setBody('');
      setPriority('Normal');
      setPinned(false);
      setBranchScope('All Branches');
      showCleanMessage(
        'Announcement published — now live on the Dashboard and Notifications.',
        'success'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTogglePin = async (item: FirmAnnouncement) => {
    await togglePinAnnouncement(item.id);
    showCleanMessage(
      item.pinned ? 'Announcement unpinned.' : 'Announcement pinned to Dashboard top.',
      'info'
    );
  };

  const handleDelete = async (item: FirmAnnouncement) => {
    await deleteAnnouncement(item.id);
    showCleanMessage('Announcement removed.', 'info');
  };

  const canManageItem = (item: FirmAnnouncement): boolean => {
    if (canModerateAll) return true;
    const userEmail = String(effectiveUser?.email || '').toLowerCase();
    const userName = String(effectiveUser?.name || '').toLowerCase();
    if (userEmail && item.issuerEmail && item.issuerEmail.toLowerCase() === userEmail) {
      return true;
    }
    if (userName && item.issuer.toLowerCase() === userName) {
      return true;
    }
    return false;
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/35 text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-center shrink-0">
            <Megaphone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight">
              Firm Announcements
            </h1>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5 leading-relaxed">
              Post firm-wide directives, court notices, and branch updates. Published notices appear immediately in Notifications and the Dashboard announcements block.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setComposerOpen((prev) => !prev)}
          className={`h-9 px-4 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 shrink-0 cursor-pointer ${
            composerOpen
              ? 'border border-[#D9DFE6] dark:border-[#374350] bg-white hover:bg-[#F5F6F7] dark:bg-[#232A33] dark:hover:bg-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE]'
              : 'bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] text-white shadow-xs'
          }`}
        >
          {composerOpen ? (
            <>
              <X className="w-3.5 h-3.5" />
              <span>Hide Composer</span>
            </>
          ) : (
            <>
              <Plus className="w-4 h-4" />
              <span>New Announcement</span>
            </>
          )}
        </button>
      </div>

      {/* Main Two-Column Grid: Composer (or Top Full Form) + Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {composerOpen && (
          <section className="lg:col-span-5 rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="px-5 py-3.5 bg-[#1B2A38] border-b border-[#2B3E50] text-white flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Send className="w-4 h-4 text-[#4DB1FF] shrink-0" />
                <h2 className="text-sm font-bold tracking-tight truncate">
                  Compose Announcement
                </h2>
              </div>
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#4DB1FF] shrink-0">
                Live Broadcast
              </span>
            </div>

            <form onSubmit={handlePublish} className="p-5 space-y-4">
              {formError && (
                <div className="rounded-md bg-[#FFEFEF] dark:bg-[#AA0808]/20 border border-[#F7B9B9] dark:border-[#AA0808]/40 px-3 py-2 text-xs text-[#AA0808] dark:text-[#FF7A7A] flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="announcement-title"
                  className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]"
                >
                  Headline <span className="text-[#AA0808]">*</span>
                </label>
                <input
                  id="announcement-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Commercial Court Registry Hours Update"
                  maxLength={140}
                  className="w-full h-10 px-3 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#8A9DB2] focus:outline-none focus:bg-white dark:focus:bg-[#171C22] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/20 transition-all duration-150"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="announcement-category"
                    className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]"
                  >
                    Category
                  </label>
                  <select
                    id="announcement-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as FirmAnnouncementCategory)}
                    className="w-full h-10 px-3 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:bg-white dark:focus:bg-[#171C22] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/20 transition-all duration-150 cursor-pointer"
                  >
                    {ANNOUNCEMENT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="announcement-branch"
                    className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]"
                  >
                    Audience Scope
                  </label>
                  <select
                    id="announcement-branch"
                    value={branchScope}
                    onChange={(e) => setBranchScope(e.target.value)}
                    className="w-full h-10 px-3 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:bg-white dark:focus:bg-[#171C22] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/20 transition-all duration-150 cursor-pointer"
                  >
                    {branchScopeOptions.map((scope) => (
                      <option key={scope} value={scope}>
                        {scope}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                    Priority Level
                  </span>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#EBEEF2] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742]">
                    {(['Normal', 'Urgent'] as FirmAnnouncementPriority[]).map((level) => {
                      const active = priority === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => setPriority(level)}
                          className={`h-8 rounded-[4px] text-xs font-semibold transition-all duration-150 cursor-pointer ${
                            active
                              ? level === 'Urgent'
                                ? 'bg-[#AA0808] text-white shadow-xs'
                                : 'bg-[#0070F2] text-white shadow-xs'
                              : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
                          }`}
                        >
                          {level === 'Normal' ? 'Standard' : 'Urgent'}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                    Dashboard Placement
                  </span>
                  <button
                    type="button"
                    onClick={() => setPinned((p) => !p)}
                    className={`w-full h-10 px-3 rounded-md border text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer ${
                      pinned
                        ? 'bg-[#EBF5FF] border-[#B3D7FF] text-[#0070F2] dark:bg-[#0070F2]/20 dark:border-[#0070F2]/40 dark:text-[#4DB1FF]'
                        : 'bg-[#F5F6F7] hover:bg-[#EBF5FF]/60 border-[#D9DFE6] text-[#556B82] dark:bg-[#171C22] dark:border-[#374350] dark:text-[#A9B7C6]'
                    }`}
                  >
                    <Pin className={`w-3.5 h-3.5 ${pinned ? 'text-[#0070F2] dark:text-[#4DB1FF]' : 'text-[#8A9DB2]'}`} />
                    <span>{pinned ? 'Pinned to Top' : 'Pin to Top'}</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="announcement-body"
                  className="block text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]"
                >
                  Announcement Message <span className="text-[#AA0808]">*</span>
                </label>
                <textarea
                  id="announcement-body"
                  rows={4}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Write clear instructions, deadlines, or updates for the team..."
                  className="w-full p-3 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-xs text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#8A9DB2] focus:outline-none focus:bg-white dark:focus:bg-[#171C22] focus:border-[#0070F2] focus:ring-2 focus:ring-[#0070F2]/20 transition-all duration-150 resize-y leading-relaxed"
                />
              </div>

              <div className="rounded-md bg-[#EBF5FF]/70 dark:bg-[#0070F2]/10 border border-[#B3D7FF] dark:border-[#0070F2]/30 px-3 py-2.5 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0 mt-0.5" />
                <p className="text-[11px] text-[#1D2D3E] dark:text-[#D5DCE3] leading-relaxed">
                  Posting as{' '}
                  <span className="font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                    {effectiveUser?.name || 'Firm Staff'}
                  </span>
                  . This will immediately pop up in Notifications and update the Dashboard Firm Announcements block.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setTitle('');
                    setBody('');
                    setFormError(null);
                  }}
                  className="h-9 px-3.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#232A33] hover:bg-[#F5F6F7] dark:hover:bg-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] transition-colors cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="h-9 px-4 rounded-md bg-[#0070F2] hover:bg-[#0057D2] active:bg-[#0040B0] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-all duration-150 cursor-pointer"
                >
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? 'Publishing...' : 'Publish Announcement'}</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Announcements Feed */}
        <section
          className={`${
            composerOpen ? 'lg:col-span-7' : 'lg:col-span-12'
          } rounded-lg bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden`}
        >
          {/* Feed Filter Header */}
          <div className="px-5 py-3.5 border-b border-[#E5E8EC] dark:border-[#2E3742] bg-[#F5F6F7]/70 dark:bg-[#171C22] flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#EBEEF2] dark:bg-[#12171C] border border-[#D9DFE6] dark:border-[#2E3742]">
              {(
                [
                  { id: 'all', label: `All (${stats.total})` },
                  { id: 'pinned', label: `Pinned (${stats.pinnedCount})` },
                  { id: 'urgent', label: `Urgent (${stats.urgentCount})` },
                ] as { id: FeedFilterTab; label: string }[]
              ).map((tab) => {
                const active = filterTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={`px-3 py-1 rounded-[4px] text-xs font-semibold tabular-nums transition-all duration-150 cursor-pointer ${
                      active
                        ? 'bg-[#0070F2] text-white shadow-xs'
                        : 'text-[#556B82] dark:text-[#A9B7C6] hover:text-[#1D2D3E] dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-[#556B82]" />
              <select
                aria-label="Filter announcements by category"
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="h-8 px-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#374350] text-xs font-medium text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2] cursor-pointer"
              >
                <option value="All">All Categories</option>
                {ANNOUNCEMENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Feed Items */}
          <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
            {filteredAnnouncements.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-2">
                <Megaphone className="w-8 h-8 text-[#8A9DB2] mx-auto" />
                <p className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                  No announcements match this filter
                </p>
                <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                  Adjust the category filter or publish a new firm announcement.
                </p>
              </div>
            ) : (
              filteredAnnouncements.map((item) => {
                const canManage = canManageItem(item);
                const timestamp = formatAnnouncementTimestamp(item.createdAtIso, item.date);

                return (
                  <article
                    key={item.id}
                    className={`p-5 transition-colors duration-150 ${
                      item.pinned
                        ? 'bg-[#EBF5FF]/55 hover:bg-[#EBF5FF]/85 dark:bg-[#0070F2]/[0.08] dark:hover:bg-[#0070F2]/[0.12]'
                        : 'hover:bg-[#F5F6F7]/70 dark:hover:bg-[#232A33]/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.pinned && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-bold uppercase tracking-wider bg-[#0070F2] text-white">
                            <Pin className="w-2.5 h-2.5" />
                            Pinned
                          </span>
                        )}
                        {item.priority === 'Urgent' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-bold uppercase tracking-wider bg-[#FFEFEF] border border-[#F7B9B9] text-[#AA0808] dark:bg-[#AA0808]/20 dark:border-[#AA0808]/40 dark:text-[#FF7A7A]">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Urgent
                          </span>
                        )}
                        <span className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                          {item.category}
                        </span>
                        <span className="text-[#8A9DB2]">·</span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                          <Building2 className="w-3 h-3 text-[#556B82]" />
                          {item.branchScope}
                        </span>
                      </div>

                      {canManage && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleTogglePin(item)}
                            title={item.pinned ? 'Unpin announcement' : 'Pin announcement'}
                            className="p-1.5 rounded-md text-[#556B82] hover:text-[#0070F2] hover:bg-[#EBF5FF] dark:hover:text-[#4DB1FF] dark:hover:bg-[#24394E] transition-colors cursor-pointer"
                          >
                            {item.pinned ? (
                              <PinOff className="w-3.5 h-3.5" />
                            ) : (
                              <Pin className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(item)}
                            title="Delete announcement"
                            className="p-1.5 rounded-md text-[#556B82] hover:text-[#AA0808] hover:bg-[#FFEFEF] dark:hover:bg-[#AA0808]/20 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-2 leading-snug">
                      {item.title}
                    </h3>

                    <p className="text-xs text-[#1D2D3E]/85 dark:text-[#D5DCE3] mt-1.5 leading-relaxed whitespace-pre-line">
                      {item.body}
                    </p>

                    <div className="mt-3.5 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-6 h-6 rounded-[4px] bg-[#1B2A38] text-[#4DB1FF] text-[10px] font-bold flex items-center justify-center shrink-0">
                          {getInitials(item.issuer)}
                        </div>
                        <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] truncate">
                          <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                            {item.issuer}
                          </span>
                          {item.issuerRole && (
                            <span className="text-[#556B82] dark:text-[#8A9DB2]">
                              {' '}
                              · {item.issuerRole}
                            </span>
                          )}
                        </div>
                      </div>

                      <span className="inline-flex items-center gap-1 text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums shrink-0">
                        <Clock className="w-3 h-3" />
                        {timestamp}
                      </span>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

export default AnnouncementsHub;
