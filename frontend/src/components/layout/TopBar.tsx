import { FileSpreadsheet, LogOut, Settings, Search, X, RefreshCw, Plus, Menu } from "lucide-react";
import { motion } from "motion/react";
import { useMemo, useState, useEffect, useRef } from "react";
import { FwMark } from "./FwMark";
import { TrainerAvatar } from "./TrainerAvatar";
import { Button } from "../ui/Button";
import { getDisplayMemberStatus } from "../../lib/utils";
import type { Trainer, Member } from "../../types";

interface TopBarProps {
  hideSettingsButton?: boolean;
  onOpenMenu?: () => void;
  trainer: Trainer;
  onLogout: () => void;
  onSettings?: () => void;
  onReports?: () => void;
  onAddMember?: () => void;
  members?: Member[];
  onSelectMember?: (memberId: string) => void;
}

export function TopBar({ trainer, onLogout, onSettings, onReports, onAddMember, members = [], onSelectMember, hideSettingsButton = false, onOpenMenu }: TopBarProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);

  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.trim().toLowerCase().replace(/\s+/g, " ");
    const compactQuery = q.replace(/[^a-z0-9]/g, "");
    const queryDigits = q.replace(/\D/g, "");
    const phoneQuery = queryDigits.length > 10 && queryDigits.startsWith("91") ? queryDigits.slice(-10) : queryDigits;
    return members.filter((member) => {
      if (member.status === "Deleted") return false;
      const normalizedName = member.name.toLowerCase().replace(/[^a-z0-9]/g, "");
      const normalizedRegNo = member.regNo.toLowerCase().replace(/[^a-z0-9]/g, "");
      const normalizedPhone = member.phone.replace(/\D/g, "");
      return member.name.toLowerCase().includes(q)
        || Boolean(compactQuery && normalizedName.includes(compactQuery))
        || Boolean(compactQuery && normalizedRegNo.includes(compactQuery))
        || Boolean(phoneQuery && normalizedPhone.includes(phoneQuery));
    }).slice(0, 6);
  }, [searchQuery, members]);

  const selectMember = (memberId: string) => {
    if (onSelectMember) {
      onSelectMember(memberId);
    }
    setSearchQuery("");
    setIsOpen(false);
    setIsMobileSearchOpen(false);
    setSelectedIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      setIsMobileSearchOpen(false);
      setSelectedIndex(-1);
      inputRef.current?.blur();
      mobileInputRef.current?.blur();
      return;
    }
    if (searchResults.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % searchResults.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + searchResults.length) % searchResults.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const resultIndex = selectedIndex >= 0 ? selectedIndex : 0;
      if (resultIndex < searchResults.length) {
        const targetMember = searchResults[resultIndex];
        if (targetMember) {
          selectMember(targetMember.id);
        }
      }
    }
  };

  // Keyboard shortcut to focus search input: '/' key
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (e.key === "/") {
        e.preventDefault();
        if (window.matchMedia("(max-width: 767px)").matches) {
          setIsMobileSearchOpen(true);
          window.setTimeout(() => mobileInputRef.current?.focus(), 50);
        } else {
          inputRef.current?.focus();
          setIsOpen(true);
        }
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setSelectedIndex(-1);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <motion.header
      aria-label="Trainer navigation"
      className="sticky top-0 z-30 border-b border-border-default bg-white/95 text-text-primary shadow-[0_2px_12px_rgba(26,26,46,0.06)] backdrop-blur-xl"
      initial={{ y: -80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ type: "spring", stiffness: 260, damping: 28, delay: 0.1 }}
    >
      <div className="mx-auto flex min-h-16 max-w-[1500px] items-center justify-between gap-2 px-3 py-2 sm:gap-4 sm:px-4 sm:py-3 lg:min-h-20 lg:px-8 lg:py-4">
        {onOpenMenu && <button type="button" className="gym-menu-trigger" aria-label="Open gym menu" aria-haspopup="dialog" onClick={onOpenMenu}><Menu size={22} /></button>}
        <div className="gym-topbar-brand shrink-0 sm:hidden">
          <FwMark compact />
        </div>
        <div className="gym-topbar-brand hidden shrink-0 sm:block">
          <FwMark />
        </div>

        {/* Desktop Quick Search Input */}
        <div ref={containerRef} className="relative flex-1 max-w-[280px] md:max-w-[340px] lg:max-w-[420px] hidden md:block mx-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" size={16} />
            <input
              ref={inputRef}
              type="text"
              aria-label="Quick search"
              placeholder="Quick search... (Press /)"
              value={searchQuery}
              onFocus={() => setIsOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSelectedIndex(-1);
                setIsOpen(true);
              }}
              onKeyDown={handleKeyDown}
              className="studio-input w-full rounded-xl py-2 pl-10 pr-10 text-[13px] font-semibold transition-all duration-150"
            />
            {searchQuery ? (
              <button
                onClick={() => {
                  setSearchQuery("");
                  setSelectedIndex(-1);
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
              >
                <X size={14} />
              </button>
            ) : (
              <div className="absolute right-3.5 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded border border-border-default bg-white text-[10px] font-bold text-text-muted select-none">
                /
              </div>
            )}
          </div>

          {/* Autocomplete Dropdown */}
          {isOpen && searchQuery.trim() && (
            <div role="listbox" aria-label="Member search results" className="absolute left-0 right-0 top-full z-50 mt-2 max-h-[360px] overflow-y-auto overflow-hidden rounded-xl border border-border-default bg-white p-1.5 shadow-[0_16px_36px_rgba(26,26,46,0.14)] scrollbar-hide">
              {searchResults.length > 0 ? (
                searchResults.map((member, idx) => {
                  const isSelected = idx === selectedIndex;
                  const status = getDisplayMemberStatus(member);
                  return (
                    <button
                      key={member.id}
                      onClick={() => selectMember(member.id)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-left transition ${
                        isSelected ? "bg-brand-primary-light text-text-primary" : "text-text-secondary hover:bg-surface-raised"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-default bg-surface-raised">
                          {member.avatar ? (
                            <img src={member.avatar} alt={member.name} className="h-full w-full object-cover" />
                          ) : (
                            <span className="text-[11px] font-bold text-text-secondary">{member.name.slice(0, 2).toUpperCase()}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] font-bold text-brand-primary">{member.regNo}</span>
                            <span className={`inline-block h-1.5 w-1.5 rounded-full ${
                              status === "Active" ? "bg-emerald-400" : status === "Scheduled" ? "bg-amber-400" : status === "Suspended" ? "bg-slate-400" : "bg-rose-400"
                            }`} />
                          </div>
                          <div className="mt-0.5 truncate text-[13px] font-semibold leading-tight text-text-primary">{member.name}</div>
                        </div>
                      </div>
                      <div className="text-right shrink-0 pl-2">
                        <div className="text-[10px] font-bold text-text-secondary">{member.planType}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-text-muted">{member.phone}</div>
                      </div>
                    </button>
                  );
                })
              ) : (
                <div className="py-4 text-center text-[12px] font-semibold text-text-secondary">No matching members. Try a name, phone, or ID.</div>
              )}
            </div>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
          {/* Mobile Search Button */}
          {members.length > 0 && (
            <div className="md:hidden">
              <Button
                variant="ghost"
                className="!h-10 !w-10 !p-0 !text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary"
                onClick={() => {
                  setIsMobileSearchOpen(true);
                  setTimeout(() => mobileInputRef.current?.focus(), 50);
                }}
                aria-label="Search members"
              >
                <Search size={22} />
              </Button>
            </div>
          )}

          {onSettings ? (
            <button
              type="button"
              className="focus-ring group flex shrink-0 items-center gap-2 rounded-full px-1 py-1 text-right transition hover:bg-surface-raised sm:gap-3 sm:px-2"
              aria-label="Open profile settings"
              title="Open profile settings"
              onClick={onSettings}
            >
              <span className="hidden leading-tight sm:block">
                <span className="block text-[16px] font-bold group-hover:text-brand-primary">{trainer.name}</span>
                <span className="block text-[12px] font-medium text-text-muted">{trainer.email}</span>
              </span>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-default bg-brand-primary-light ring-1 ring-white shadow-sm sm:h-11 sm:w-11">
                <TrainerAvatar trainer={trainer} className="h-full w-full object-cover" />
              </span>
            </button>
          ) : (
            <>
              <div className="hidden text-right sm:block leading-tight">
                <p className="text-[16px] font-bold">{trainer.name}</p>
                <p className="text-[12px] font-medium text-text-muted">{trainer.email}</p>
              </div>
              <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-default bg-brand-primary-light ring-1 ring-white shadow-sm">
                <TrainerAvatar trainer={trainer} className="h-full w-full object-cover" />
              </div>
            </>
          )}
          {onAddMember && (
            <Button
              aria-label="Add member"
              title="Add member"
              className="!h-10 !min-h-10 !w-10 !p-0 sm:!h-11 sm:!min-h-11 sm:!w-auto sm:!px-3 lg:!px-4"
              onClick={onAddMember}
            >
              <Plus size={18} />
              <span className="hidden sm:inline lg:hidden">Add</span>
              <span className="hidden lg:inline">Add member</span>
            </Button>
          )}
          {onReports && (
            <Button aria-label="Reports and member data" title="Reports and member data" variant="ghost" className="!h-10 !w-10 !p-0 !text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary sm:!h-11 sm:!w-11" onClick={onReports}>
              <FileSpreadsheet size={22} />
            </Button>
          )}
          {onSettings && !hideSettingsButton && (
            <Button aria-label="Settings" title="Settings" variant="ghost" className="!hidden !h-10 !w-10 !p-0 !text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary sm:!inline-flex sm:!h-11 sm:!w-11" onClick={onSettings}>
              <Settings size={22} />
            </Button>
          )}
          <Button
            aria-label="Refresh App"
            title="Refresh App"
            variant="ghost"
            className="!hidden !h-10 !w-10 !p-0 !text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary sm:!inline-flex sm:!h-11 sm:!w-11 group"
            onClick={async () => {
              if (navigator.serviceWorker) {
                try {
                  const regs = await navigator.serviceWorker.getRegistrations();
                  for (const r of regs) {
                    await r.unregister();
                  }
                } catch (e) {
                  console.warn("Failed to unregister service worker:", e);
                }
              }
              if (window.caches) {
                try {
                  const keys = await caches.keys();
                  for (const k of keys) {
                    await caches.delete(k);
                  }
                } catch (e) {
                  console.warn("Failed to delete cache keys:", e);
                }
              }
              window.location.reload();
            }}
          >
            <RefreshCw size={22} className="group-hover:rotate-180 transition-transform duration-500 ease-out" />
          </Button>
          <Button aria-label="Logout" title="Logout" variant="ghost" className="!h-10 !w-10 !p-0 !text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary sm:!h-11 sm:!w-11" onClick={onLogout}>
            <LogOut size={22} />
          </Button>
        </div>
      </div>

      {/* Mobile Search Overlay Modal */}
      {isMobileSearchOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-surface-base p-4 md:hidden">
          <div className="flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
              <input
                ref={mobileInputRef}
                type="text"
                placeholder="Search name, phone, or reg no..."
                aria-label="Quick search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSelectedIndex(-1);
                }}
                onKeyDown={handleKeyDown}
                className="studio-input w-full rounded-xl py-2.5 pl-10 pr-4 text-[15px] font-semibold"
              />
            </div>
            <button
              onClick={() => {
                setIsMobileSearchOpen(false);
                setSearchQuery("");
              }}
              className="p-2 text-text-secondary hover:text-text-primary"
            >
              <X size={24} />
            </button>
          </div>

          <div className="mt-4 flex-1 overflow-y-auto space-y-2 pb-8">
            {searchResults.length > 0 ? (
              searchResults.map((member) => (
                <button
                  key={member.id}
                  onClick={() => selectMember(member.id)}
                  className="flex w-full items-center justify-between rounded-xl border border-border-default bg-white p-3.5 text-left transition hover:bg-surface-raised active:bg-surface-overlay"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-default bg-surface-raised">
                      {member.avatar ? (
                        <img src={member.avatar} alt={member.name} className="h-full w-full object-cover" />
                      ) : (
                        <span className="text-[13px] font-bold text-text-secondary">{member.name.slice(0, 2).toUpperCase()}</span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-bold text-brand-primary">{member.regNo}</span>
                        <span className={`inline-block h-1.5 w-1.5 rounded-full ${
                          getDisplayMemberStatus(member) === "Active" ? "bg-emerald-400" : getDisplayMemberStatus(member) === "Scheduled" ? "bg-amber-400" : getDisplayMemberStatus(member) === "Suspended" ? "bg-slate-400" : "bg-rose-400"
                        }`} />
                      </div>
                      <div className="mt-0.5 truncate text-[15px] font-semibold text-text-primary">{member.name}</div>
                      <div className="mt-0.5 text-[12px] text-text-secondary">{member.trainingType || "General"} · {member.planType}</div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 pl-2">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      getDisplayMemberStatus(member) === "Active" ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : getDisplayMemberStatus(member) === "Scheduled" ? "bg-amber-50 text-amber-800 border border-amber-200" : getDisplayMemberStatus(member) === "Suspended" ? "bg-slate-100 text-slate-700 border border-slate-200" : "bg-rose-50 text-rose-800 border border-rose-200"
                    }`}>
                      {getDisplayMemberStatus(member)}
                    </span>
                    <div className="mt-1 font-mono text-[11px] text-text-muted">{member.phone}</div>
                  </div>
                </button>
              ))
            ) : searchQuery.trim() ? (
              <div className="py-8 text-center text-[14px] text-text-secondary">No matching members. Try another name, phone, or ID.</div>
            ) : (
              <div className="py-8 text-center text-[13px] font-medium leading-relaxed text-text-secondary">
                Search by name, phone number, or registration ID <br /> to open a member profile.
              </div>
            )}
          </div>
        </div>
      )}
    </motion.header>
  );
}
