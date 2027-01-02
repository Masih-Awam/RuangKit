import React, { useMemo, useState } from 'react';
import { Pencil, Play, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import type { AppState, AutomationRule, Scene } from '@ruangkit/contracts';
import type { WsCommandResult } from '../../shared/session/commandResult.ts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { Select } from '../../shared/ui/Select.tsx';
import { describeRuleIssue, describeRuleSummary, describeSceneSummary } from './automationCatalog.ts';
import { AutomationEditorModal } from './AutomationEditorModal.tsx';
import { SceneEditorModal } from './SceneEditorModal.tsx';

const SCENE_PAGE_SIZES = [8, 16, 32] as const;
const RULE_PAGE_SIZES = [6, 12, 24] as const;

interface AutomationsViewProps {
  state: AppState;
  onRunScene: (sceneId: string) => void;
  onAddScene: (scene: Omit<Scene, 'id'>) => string | undefined;
  onUpdateScene?: (sceneId: string, scene: Omit<Scene, 'id'>) => string | undefined;
  onDeleteScene: (sceneId: string) => void;
  onToggleAutomation: (ruleId: string) => void;
  onTestRunAutomation: (ruleId: string) => void;
  onAddAutomation: (rule: Omit<AutomationRule, 'id'>) => string | undefined;
  onUpdateAutomation?: (ruleId: string, rule: Omit<AutomationRule, 'id'>) => string | undefined;
  onDeleteAutomation: (ruleId: string) => void;
  onNotifyError: (title: string, message?: string) => void;
  token?: string | null;
  commandResult?: WsCommandResult | null;
}

export const AutomationsView: React.FC<AutomationsViewProps> = ({
  state,
  onRunScene,
  onAddScene,
  onUpdateScene,
  onDeleteScene,
  onToggleAutomation,
  onTestRunAutomation,
  onAddAutomation,
  onUpdateAutomation,
  onDeleteAutomation,
  onNotifyError,
  token,
  commandResult,
}) => {
  const [tab, setTab] = useState<'rules' | 'scenes'>('rules');
  const [searchQuery, setSearchQuery] = useState('');
  const [ruleFilter, setRuleFilter] = useState<'all' | 'enabled' | 'disabled' | 'issues'>('all');
  const [triggerFilter, setTriggerFilter] = useState<'all' | 'device' | 'schedule'>('all');
  const [createChoice, setCreateChoice] = useState(false);
  const [ruleModal, setRuleModal] = useState<{ open: boolean; rule?: AutomationRule | null }>({ open: false });
  const [sceneModal, setSceneModal] = useState<{ open: boolean; scene?: Scene | null }>({ open: false });
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredScenes = useMemo(
    () =>
      state.scenes.filter((scene) => {
        if (!normalizedQuery) return true;
        return (
          scene.name.toLowerCase().includes(normalizedQuery) ||
          describeSceneSummary(state, scene).toLowerCase().includes(normalizedQuery)
        );
      }),
    [normalizedQuery, state]
  );
  const filteredRules = useMemo(
    () =>
      state.automations.filter((rule) => {
        if (ruleFilter === 'enabled' && !rule.enabled) return false;
        if (ruleFilter === 'disabled' && rule.enabled) return false;
        if (ruleFilter === 'issues' && !describeRuleIssue(state, rule)) return false;
        if (triggerFilter === 'schedule' && rule.trigger.type !== 'schedule') return false;
        if (triggerFilter === 'device' && rule.trigger.type === 'schedule') return false;
        if (!normalizedQuery) return true;
        return (
          rule.name.toLowerCase().includes(normalizedQuery) ||
          describeRuleSummary(state, rule).toLowerCase().includes(normalizedQuery)
        );
      }),
    [normalizedQuery, ruleFilter, state, triggerFilter]
  );

  const scenePagination = usePagination({
    totalItems: filteredScenes.length,
    initialPageSize: 8,
    pageSizeOptions: SCENE_PAGE_SIZES,
  });
  const rulePagination = usePagination({
    totalItems: filteredRules.length,
    initialPageSize: 6,
    pageSizeOptions: RULE_PAGE_SIZES,
  });
  const visibleScenes = scenePagination.slicePage(filteredScenes);
  const visibleRules = rulePagination.slicePage(filteredRules);

  const saveRule = (rule: Omit<AutomationRule, 'id'>, ruleId?: string) =>
    ruleId && onUpdateAutomation ? onUpdateAutomation(ruleId, rule) : onAddAutomation(rule);
  const saveScene = (scene: Omit<Scene, 'id'>, sceneId?: string) =>
    sceneId && onUpdateScene ? onUpdateScene(sceneId, scene) : onAddScene(scene);

  const confirmDelete = (label: string, action: () => void) => {
    if (window.confirm(`Delete ${label}? This action cannot be undone.`)) action();
  };

  const tabButton = (value: 'rules' | 'scenes', label: string, index: number) => (
    <button
      ref={(el) => { tabRefs.current[index] = el; }}
      type="button"
      id={`automations-tab-${value}`}
      onClick={() => { setTab(value); setCreateChoice(false); }}
      role="tab"
      aria-label={`${label} tab`}
      aria-selected={tab === value}
      aria-controls={`automations-panel-${value}`}
      tabIndex={tab === value ? 0 : -1}
      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
        tab === value ? 'bg-primary text-on-primary' : 'bg-surface text-ink-muted rk-pill-shadow'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-4 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">Automations</h1>
        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-1"
            role="tablist"
            aria-label="Automation views"
            onKeyDown={(e) => {
              const order = ['rules', 'scenes'] as const;
              const idx = order.indexOf(tab);
              let nextIdx = -1;
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') nextIdx = (idx + 1) % order.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = order.length - 1;
              if (nextIdx >= 0) {
                e.preventDefault();
                setTab(order[nextIdx]);
                setCreateChoice(false);
                tabRefs.current[nextIdx]?.focus();
              }
            }}
          >
            {tabButton('rules', 'Rules', 0)}
            {tabButton('scenes', 'Scenes', 1)}
          </div>
          <button
            type="button"
            onClick={() => setCreateChoice((v) => !v)}
            aria-label="Create"
            aria-expanded={createChoice}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Create
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px] sm:max-w-xs">
          <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              scenePagination.resetPage();
              rulePagination.resetPage();
            }}
            placeholder={tab === 'rules' ? 'Search rules...' : 'Search scenes...'}
            aria-label="Search automations"
            className="w-full pl-10 pr-4 py-2 rounded-full bg-surface text-xs text-ink placeholder:text-ink-subtle rk-pill-shadow"
          />
        </div>
        {tab === 'rules' && (
          <>
            <Select
              ariaLabel="Filter rules"
              variant="pill"
              value={ruleFilter}
              onChange={(next) => {
                setRuleFilter(next as typeof ruleFilter);
                rulePagination.resetPage();
              }}
              options={[
                { value: 'all', label: 'All rules' },
                { value: 'enabled', label: 'Enabled' },
                { value: 'disabled', label: 'Disabled' },
                { value: 'issues', label: 'Has issue' },
              ]}
              className="border border-border"
            />
            <Select
              ariaLabel="Filter by trigger"
              variant="pill"
              value={triggerFilter}
              onChange={(next) => {
                setTriggerFilter(next as typeof triggerFilter);
                rulePagination.resetPage();
              }}
              options={[
                { value: 'all', label: 'All triggers' },
                { value: 'device', label: 'Device / sensor' },
                { value: 'schedule', label: 'Schedule' },
              ]}
              className="border border-border"
            />
          </>
        )}
      </div>

      {createChoice && (
        <div className="flex flex-wrap gap-2" data-create-choice>
          <button
            type="button"
            onClick={() => { setCreateChoice(false); setRuleModal({ open: true }); }}
            className="px-3.5 py-1.5 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow"
          >
            New Rule
          </button>
          <button
            type="button"
            onClick={() => { setCreateChoice(false); setSceneModal({ open: true }); }}
            className="px-3.5 py-1.5 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow"
          >
            New Scene
          </button>
        </div>
      )}

      {tab === 'scenes' ? (
        <section
          role="tabpanel"
          id="automations-panel-scenes"
          aria-labelledby="automations-tab-scenes"
          aria-label="Scenes"
          className="space-y-2.5"
        >
          {filteredScenes.length === 0 ? (
            <div className="rk-card p-6 text-center text-xs text-ink-muted">
              {state.scenes.length === 0 ? 'No scenes created yet.' : 'No scenes matched your search.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visibleScenes.map((scene) => (
                <div key={scene.id} className="rk-card rk-card-hover p-3.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" />
                      <span className="text-sm font-semibold text-ink truncate">{scene.name}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => onRunScene(scene.id)}
                        className="text-xs font-semibold text-accent px-2 py-1 rounded-full hover:bg-success-bg">
                        Run
                      </button>
                      <button type="button" onClick={() => setSceneModal({ open: true, scene })}
                        aria-label={`Edit scene ${scene.name}`}
                        className="w-7 h-7 rounded-full text-ink-subtle hover:text-ink flex items-center justify-center">
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button type="button"
                        onClick={() => confirmDelete(`scene ${scene.name}`, () => onDeleteScene(scene.id))}
                        aria-label={`Delete scene ${scene.name}`}
                        className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-ink-muted line-clamp-2" title={describeSceneSummary(state, scene)}>
                    {describeSceneSummary(state, scene)}
                  </p>
                  {scene.disabledReason && (
                    <p className="text-[11px] text-error">{scene.disabledReason}</p>
                  )}
                </div>
              ))}
            </div>
          )}
          <Pagination
            page={scenePagination.page}
            pageCount={scenePagination.pageCount}
            pageSize={scenePagination.pageSize}
            totalItems={filteredScenes.length}
            pageSizeOptions={SCENE_PAGE_SIZES}
            onPageChange={scenePagination.setPage}
            onPageSizeChange={scenePagination.setPageSize}
            className="pt-1"
          />
        </section>
      ) : (
        <section
          role="tabpanel"
          id="automations-panel-rules"
          aria-labelledby="automations-tab-rules"
          aria-label="Rules"
          className="space-y-2.5"
        >
          {filteredRules.length === 0 ? (
            <div className="rk-card p-8 text-center text-xs text-ink-muted">
              {state.automations.length === 0 ? 'No automation rules yet.' : 'No rules matched your filters.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visibleRules.map((rule) => (
                <div key={rule.id} className="rk-card rk-card-hover p-4 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink truncate">{rule.name}</span>
                    <ToggleSwitch checked={rule.enabled}
                      onChange={() => onToggleAutomation(rule.id)}
                      ariaLabel={`Toggle ${rule.name}`} size="sm" />
                  </div>
                  <p className="text-[11px] text-ink-muted line-clamp-2" title={describeRuleSummary(state, rule)}>
                    {describeRuleSummary(state, rule)}
                  </p>
                  {(rule.disabledReason || (!rule.enabled ? describeRuleIssue(state, rule) : undefined)) && (
                    <p className="text-[11px] text-error">
                      {rule.disabledReason || describeRuleIssue(state, rule)}
                    </p>
                  )}
                  {rule.lastResult && (
                    <p className="text-[10px] text-ink-subtle" data-last-result={rule.lastResult}>
                      Last: {rule.lastResult}{rule.lastRun ? ` · ${new Date(rule.lastRun).toLocaleString()}` : ''}
                    </p>
                  )}
                  <div className="flex items-center justify-between pt-2 border-t border-border">
                    <button type="button"
                      onClick={() => onTestRunAutomation(rule.id)}
                      aria-label={`Test ${rule.name} (sends actual commands)`}
                      title="Sends actual device commands"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-accent">
                      <Play className="w-3.5 h-3.5" /> Test
                    </button>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => setRuleModal({ open: true, rule })}
                        aria-label={`Edit ${rule.name}`}
                        className="w-7 h-7 rounded-full text-ink-subtle hover:text-ink flex items-center justify-center">
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button type="button"
                        onClick={() => confirmDelete(`automation ${rule.name}`, () => onDeleteAutomation(rule.id))}
                        aria-label={`Delete ${rule.name}`}
                        className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <Pagination
            page={rulePagination.page}
            pageCount={rulePagination.pageCount}
            pageSize={rulePagination.pageSize}
            totalItems={filteredRules.length}
            pageSizeOptions={RULE_PAGE_SIZES}
            onPageChange={rulePagination.setPage}
            onPageSizeChange={rulePagination.setPageSize}
            className="pt-1"
          />
        </section>
      )}

      <AutomationEditorModal
        open={ruleModal.open} rule={ruleModal.rule} state={state} token={token}
        commandResult={commandResult} onClose={() => setRuleModal({ open: false })}
        onSave={saveRule}
      />
      <SceneEditorModal
        open={sceneModal.open} scene={sceneModal.scene} state={state} token={token}
        commandResult={commandResult} onClose={() => setSceneModal({ open: false })}
        onSave={saveScene}
      />
    </div>
  );
};
