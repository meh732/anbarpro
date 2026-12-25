import React, { useEffect, useState, useCallback } from 'react';
import { HelpCircle, X, ChevronLeft, ChevronRight, RotateCcw, Check, Lightbulb, EyeOff, ChevronDown, ChevronUp } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  SECTION_ONBOARDING_GUIDES,
  ONBOARDING_MAX_AUTO_VIEWS,
  normalizeTabGuideKey,
} from '../data/onboardingGuides';

interface OnboardingStore {
  views: Record<string, number>;
  dismissed: Record<string, boolean>;
  disabled: boolean;
}

const getStorageKey = (userId: string) => `anbarmeh_onboarding_v1_${userId || 'guest'}`;

const readStore = (userId: string): OnboardingStore => {
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    if (!raw) return { views: {}, dismissed: {}, disabled: false };
    const parsed = JSON.parse(raw);
    return {
      views: parsed?.views && typeof parsed.views === 'object' ? parsed.views : {},
      dismissed: parsed?.dismissed && typeof parsed.dismissed === 'object' ? parsed.dismissed : {},
      disabled: !!parsed?.disabled,
    };
  } catch {
    return { views: {}, dismissed: {}, disabled: false };
  }
};

const writeStore = (userId: string, store: OnboardingStore) => {
  try {
    localStorage.setItem(getStorageKey(userId), JSON.stringify(store));
  } catch {
    // Ignore storage quota / private-mode errors safely
  }
};

export const TRIGGER_SECTION_GUIDE_EVENT = 'anbarmeh-toggle-section-guide';

export const triggerSectionGuideToggle = () => {
  window.dispatchEvent(new CustomEvent(TRIGGER_SECTION_GUIDE_EVENT));
};

export const ContextualOnboardingHint: React.FC = () => {
  const { activeTab, currentUser, isAuthenticated } = useApp();
  const userId = currentUser?.id || 'guest';
  const guideKey = normalizeTabGuideKey(activeTab);
  const guide = SECTION_ONBOARDING_GUIDES[guideKey];

  const [isVisible, setIsVisible] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isManualOpen, setIsManualOpen] = useState(false);
  const [viewCountForTab, setViewCountForTab] = useState(1);
  const [activeOptionIdx, setActiveOptionIdx] = useState(0);
  const [storeDisabled, setStoreDisabled] = useState(false);

  // Auto-show guide up to ONBOARDING_MAX_AUTO_VIEWS times per section per user
  useEffect(() => {
    if (!isAuthenticated || !guide) {
      setIsVisible(false);
      return;
    }

    const store = readStore(userId);
    setStoreDisabled(store.disabled);
    setActiveOptionIdx(0);
    setIsManualOpen(false);

    if (store.disabled || store.dismissed[guideKey]) {
      setIsVisible(false);
      setViewCountForTab(store.views[guideKey] || 0);
      return;
    }

    const currentViews = store.views[guideKey] || 0;
    if (currentViews < ONBOARDING_MAX_AUTO_VIEWS) {
      const nextViews = currentViews + 1;
      const updatedStore: OnboardingStore = {
        ...store,
        views: { ...store.views, [guideKey]: nextViews },
      };
      writeStore(userId, updatedStore);
      setViewCountForTab(nextViews);
      // Show expanded on very first visit, compact on second visit
      setIsExpanded(nextViews === 1);
      setIsVisible(true);
    } else {
      setViewCountForTab(currentViews);
      setIsVisible(false);
    }
  }, [guideKey, userId, isAuthenticated, guide]);

  // Listen to Navbar "?" Help button to toggle the current section's guide anytime
  useEffect(() => {
    const handleToggle = () => {
      if (!guide) return;
      setIsVisible(prev => {
        if (prev) {
          setIsManualOpen(false);
          return false;
        }
        setIsManualOpen(true);
        setIsExpanded(true);
        setActiveOptionIdx(0);
        return true;
      });
    };

    window.addEventListener(TRIGGER_SECTION_GUIDE_EVENT, handleToggle);
    return () => window.removeEventListener(TRIGGER_SECTION_GUIDE_EVENT, handleToggle);
  }, [guide]);

  // Allow closing with Escape key
  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsVisible(false);
        setIsManualOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible]);

  const handleCloseTemporary = useCallback(() => {
    setIsVisible(false);
    setIsManualOpen(false);
  }, []);

  const handleDismissSectionForever = useCallback(() => {
    const store = readStore(userId);
    writeStore(userId, {
      ...store,
      dismissed: { ...store.dismissed, [guideKey]: true },
      views: { ...store.views, [guideKey]: ONBOARDING_MAX_AUTO_VIEWS },
    });
    setIsVisible(false);
    setIsManualOpen(false);
  }, [userId, guideKey]);

  const handleDisableAllHints = useCallback(() => {
    const store = readStore(userId);
    writeStore(userId, {
      ...store,
      disabled: true,
    });
    setStoreDisabled(true);
    setIsVisible(false);
    setIsManualOpen(false);
  }, [userId]);

  const handleResetAllHints = useCallback(() => {
    writeStore(userId, { views: {}, dismissed: {}, disabled: false });
    setStoreDisabled(false);
    setViewCountForTab(1);
    setActiveOptionIdx(0);
    setIsExpanded(true);
    setIsManualOpen(false);
    setIsVisible(true);
  }, [userId]);

  if (!isAuthenticated || !guide || !isVisible) return null;

  const optionTips = guide.optionTips || [];
  const currentOption = optionTips[activeOptionIdx];

  return (
    <aside
      dir="rtl"
      aria-label={guide.title}
      className="fixed bottom-20 lg:bottom-5 left-3 sm:left-5 z-40 w-[calc(100vw-1.5rem)] max-w-[340px] bg-[var(--erp-surface)] border border-[var(--erp-border-strong)] rounded-[var(--erp-card-sm-radius)] shadow-[var(--erp-dropdown-shadow)] overflow-hidden print:hidden transition-all duration-200"
    >
      {/* Compact Header */}
      <div className="px-3.5 py-2.5 bg-[var(--erp-accent)] text-white flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <HelpCircle className="w-4 h-4 text-white/85 shrink-0" />
          <h4 className="text-xs font-bold truncate">{guide.title}</h4>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!isManualOpen && viewCountForTab > 0 && (
            <span
              className="text-[10px] font-semibold bg-white/15 text-white px-1.5 py-0.5 rounded tabular-nums"
              title="این راهنما پس از ۲ بار نمایش به‌صورت خودکار پنهان می‌شود"
            >
              {viewCountForTab}/{ONBOARDING_MAX_AUTO_VIEWS}
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsExpanded(prev => !prev)}
            className="p-1 text-white/80 hover:text-white hover:bg-white/10 rounded transition-colors cursor-pointer"
            title={isExpanded ? 'جمع کردن راهنما' : 'نمایش جزئیات'}
          >
            {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleCloseTemporary}
            className="p-1 text-white/80 hover:text-white hover:bg-white/10 rounded transition-colors cursor-pointer"
            title="بستن"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-3.5 space-y-3 text-right">
        <p className="text-[11px] text-[var(--erp-text-secondary)] leading-relaxed font-medium">
          {guide.summary}
        </p>

        {isExpanded && (
          <>
            {/* Quick Steps */}
            <div className="space-y-1.5">
              {guide.steps.map((stepText, idx) => (
                <div key={idx} className="flex items-start gap-2 text-[11px] text-[var(--erp-text-muted)] leading-relaxed">
                  <span className="w-4 h-4 rounded bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] border border-[var(--erp-accent-border)] font-bold text-[10px] flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                    {idx + 1}
                  </span>
                  <span>{stepText}</span>
                </div>
              ))}
            </div>

            {/* Interactive Option-level Quick Tips */}
            {currentOption && (
              <div className="p-2.5 bg-[var(--erp-surface-subtle)] border border-[var(--erp-border)] rounded-lg space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-[var(--erp-accent-text)] flex items-center gap-1">
                    <Lightbulb className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>گزینه: {currentOption.label}</span>
                  </span>
                  {optionTips.length > 1 && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveOptionIdx(prev => (prev - 1 + optionTips.length) % optionTips.length)}
                        className="p-0.5 rounded bg-[var(--erp-surface)] border border-[var(--erp-border)] text-[var(--erp-text-secondary)] hover:text-[var(--erp-accent-text)] cursor-pointer"
                        title="گزینه قبلی"
                      >
                        <ChevronRight className="w-3 h-3" />
                      </button>
                      <span className="text-[10px] text-[var(--erp-text-muted)] font-semibold tabular-nums">
                        {activeOptionIdx + 1}/{optionTips.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveOptionIdx(prev => (prev + 1) % optionTips.length)}
                        className="p-0.5 rounded bg-[var(--erp-surface)] border border-[var(--erp-border)] text-[var(--erp-text-secondary)] hover:text-[var(--erp-accent-text)] cursor-pointer"
                        title="گزینه بعدی"
                      >
                        <ChevronLeft className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
                <p className="text-[11px] text-[var(--erp-text-secondary)] leading-relaxed">
                  {currentOption.description}
                </p>
              </div>
            )}

            {guide.proTip && (
              <div className="text-[10px] text-[var(--erp-text-muted)] border-t border-[var(--erp-border)] pt-2">
                <strong className="text-[var(--erp-text)]">نکته: </strong>
                {guide.proTip}
              </div>
            )}
          </>
        )}

        {/* Footer Controls */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--erp-border)]">
          <div className="flex items-center gap-2">
            {isManualOpen ? (
              <button
                type="button"
                onClick={handleResetAllHints}
                className="text-[10px] font-semibold text-[var(--erp-text-muted)] hover:text-[var(--erp-accent-text)] flex items-center gap-1 cursor-pointer"
                title="نمایش مجدد راهنمای خودکار برای همه بخش‌ها"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{storeDisabled ? 'فعال‌سازی مجدد همه' : 'بازنشانی آموزش‌ها'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleDisableAllHints}
                className="text-[10px] font-semibold text-[var(--erp-text-muted)] hover:text-rose-600 flex items-center gap-1 cursor-pointer"
                title="غیرفعال‌سازی تمام راهنماهای خودکار برای این کاربر"
              >
                <EyeOff className="w-3 h-3" />
                <span>عدم نمایش در همه بخش‌ها</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={isManualOpen ? handleCloseTemporary : handleDismissSectionForever}
            className="px-2.5 py-1 bg-[var(--erp-accent)] hover:bg-[var(--erp-accent-hover)] text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Check className="w-3 h-3" />
            <span>متوجه شدم</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
