import React, { useEffect, useState } from 'react';
import { MoreHorizontal, Pencil, Plus, RotateCcw, Save, X } from 'lucide-react';

interface DashboardEditToolbarProps {
  editing: boolean;
  visibleCount: number;
  hiddenCount: number;
  isDirty: boolean;
  saveError: string | null;
  legacyImportAvailable?: boolean;
  onImportLegacy?: () => void;
  onDismissLegacy?: () => void;
  onStartEdit: () => void;
  onOpenAddWidget: () => void;
  onOpenCatalog: () => void;
  onSave: () => void;
  onCancel: () => void;
  onResetLayout: () => void;
}

export const DashboardEditToolbar: React.FC<DashboardEditToolbarProps> = ({
  editing,
  visibleCount,
  hiddenCount,
  isDirty,
  saveError,
  legacyImportAvailable = false,
  onImportLegacy,
  onDismissLegacy,
  onStartEdit,
  onOpenAddWidget,
  onOpenCatalog,
  onSave,
  onCancel,
  onResetLayout,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!editing) setMenuOpen(false);
  }, [editing]);

  if (!editing) {
    return (
      <div
        aria-label="Dashboard toolbar"
        className="flex flex-wrap items-center justify-end gap-2"
      >
        <button
          type="button"
          onClick={onOpenAddWidget}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-xs font-semibold transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Widget
        </button>
        {visibleCount > 0 && (
          <button
            type="button"
            onClick={onStartEdit}
            aria-pressed={false}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white text-xs font-semibold rk-pill-shadow transition-colors"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit Dashboard
          </button>
        )}
      </div>
    );
  }

  return (
    <div aria-label="Dashboard toolbar" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
            <Pencil className="w-3.5 h-3.5 text-[#559129] dark:text-[#8CE63C]" />
            Editing dashboard
          </span>
          {isDirty && (
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[#8E5400] dark:text-[#FCD34D]">
              Unsaved changes
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenCatalog}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-xs font-semibold transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Card
            {hiddenCount > 0 && (
              <span className="rounded-full bg-white/80 dark:bg-[#161E1A] px-1.5 text-[10px] tabular-nums">
                {hiddenCount}
              </span>
            )}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label="Layout actions"
              title="Layout actions"
              aria-expanded={menuOpen}
              className="w-8 h-8 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white flex items-center justify-center transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {menuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setMenuOpen(false)}
                  aria-hidden="true"
                />
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-48 bg-white dark:bg-[#161E1A] rounded-2xl shadow-[0_14px_36px_rgba(16,28,18,0.16)] border border-[#E3EAE4] dark:border-[#2A362F] p-1.5 z-40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onResetLayout();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#142217] dark:text-[#EEF4EF] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822] flex items-center gap-2"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Layout
                  </button>
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#A8B8AC] text-xs font-semibold rk-pill-shadow hover:text-[#142217] dark:hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold hover:bg-[#487A23] dark:hover:bg-[#74B93E]"
          >
            <Save className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-2xl bg-[#FDE8E4] dark:bg-[#3B1B16] px-3.5 py-2.5 text-xs font-medium text-[#C94127] dark:text-[#FCA5A5]"
        >
          {saveError}
        </p>
      )}

      {legacyImportAvailable && (
        <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] font-medium text-[#8E5400] dark:text-[#FCD34D]">
            Legacy card layout found. Import card visibility for this account? Any legacy hero
            photo is left untouched.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onDismissLegacy}
              className="px-2.5 py-1 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#A8B8AC] text-[11px] font-semibold rk-pill-shadow"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={onImportLegacy}
              className="px-2.5 py-1 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-[11px] font-semibold"
            >
              Import legacy settings
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
