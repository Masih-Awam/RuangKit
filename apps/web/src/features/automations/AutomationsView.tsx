import React, { useMemo, useState } from 'react';
import { Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { AppState, AutomationRule, Scene, WidgetAccent } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

const SCENE_PAGE_SIZES = [8, 16, 32] as const;
const RULE_PAGE_SIZES = [6, 12, 24] as const;
const MAX_DEVICE_CHOICES = 32;

interface AutomationsViewProps {
  state: AppState;
  onRunScene: (sceneId: string) => void;
  onAddScene: (scene: Omit<Scene, 'id'>) => void;
  onDeleteScene: (sceneId: string) => void;
  onToggleAutomation: (ruleId: string) => void;
  onTestRunAutomation: (ruleId: string) => void;
  onAddAutomation: (rule: Omit<AutomationRule, 'id'>) => void;
  onDeleteAutomation: (ruleId: string) => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const AutomationsView: React.FC<AutomationsViewProps> = ({
  state,
  onRunScene,
  onAddScene,
  onDeleteScene,
  onToggleAutomation,
  onTestRunAutomation,
  onAddAutomation,
  onDeleteAutomation,
  onNotifyError,
}) => {
  const [creatingRule, setCreatingRule] = useState(false);
  const [name, setName] = useState('');
  const [mcuId, setMcuId] = useState(state.microcontrollers[0]?.id ?? '');
  const [pinName, setPinName] = useState('');
  const [operator, setOperator] = useState<'>' | '<' | '=='>('>');
  const [threshold, setThreshold] = useState('0');
  const [targetId, setTargetId] = useState(
    state.devices.find((d) => d.commandTopic)?.id ?? state.devices[0]?.id ?? ''
  );
  const [targetOn, setTargetOn] = useState(true);
  const [ruleError, setRuleError] = useState('');

  const [creatingScene, setCreatingScene] = useState(false);
  const [sceneName, setSceneName] = useState('');
  const [sceneAccent, setSceneAccent] = useState<WidgetAccent>('emerald');
  const [sceneIcon, setSceneIcon] = useState<Scene['icon']>('sun');
  const [sceneDeviceIds, setSceneDeviceIds] = useState<string[]>([]);
  const [scenePowerOn, setScenePowerOn] = useState(true);
  const [sceneError, setSceneError] = useState('');
  const [sceneDeviceQuery, setSceneDeviceQuery] = useState('');
  const [ruleDeviceQuery, setRuleDeviceQuery] = useState('');

  const resolvedMcuId =
    mcuId && state.microcontrollers.some((m) => m.id === mcuId)
      ? mcuId
      : (state.microcontrollers[0]?.id ?? '');
  const resolvedTargetId =
    targetId && state.devices.some((d) => d.id === targetId)
      ? targetId
      : (state.devices.find((d) => d.commandTopic)?.id ?? state.devices[0]?.id ?? '');
  const scenePagination = usePagination({
    totalItems: state.scenes.length,
    initialPageSize: 8,
    pageSizeOptions: SCENE_PAGE_SIZES,
  });
  const rulePagination = usePagination({
    totalItems: state.automations.length,
    initialPageSize: 6,
    pageSizeOptions: RULE_PAGE_SIZES,
  });
  const visibleScenes = scenePagination.slicePage(state.scenes);
  const visibleRules = rulePagination.slicePage(state.automations);
  const sceneFilteredDevices = useMemo(() => {
    const query = sceneDeviceQuery.trim().toLowerCase();
    if (!query) return state.devices;
    return state.devices.filter(
      (device) =>
        device.name.toLowerCase().includes(query) ||
        device.protocol.toLowerCase().includes(query) ||
        (device.mqttTopic?.toLowerCase().includes(query) ?? false)
    );
  }, [sceneDeviceQuery, state.devices]);
  const visibleSceneDevices = sceneFilteredDevices.slice(0, MAX_DEVICE_CHOICES);
  const ruleFilteredDevices = useMemo(() => {
    const query = ruleDeviceQuery.trim().toLowerCase();
    if (!query) return state.devices;
    return state.devices.filter(
      (device) =>
        device.name.toLowerCase().includes(query) ||
        device.protocol.toLowerCase().includes(query) ||
        (device.mqttTopic?.toLowerCase().includes(query) ?? false)
    );
  }, [ruleDeviceQuery, state.devices]);
  const ruleDeviceChoices = useMemo(() => {
    const selected = state.devices.find((device) => device.id === resolvedTargetId);
    const base = ruleFilteredDevices.slice(0, MAX_DEVICE_CHOICES);
    if (selected && !base.some((device) => device.id === selected.id)) {
      return [selected, ...base].slice(0, MAX_DEVICE_CHOICES);
    }
    return base;
  }, [resolvedTargetId, ruleFilteredDevices, state.devices]);

  const handleCreateRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      const msg = 'Rule name required.';
      setRuleError(msg);
      onNotifyError('Invalid rule', msg);
      return;
    }
    if (!resolvedMcuId || !resolvedTargetId || !pinName.trim()) {
      const msg = 'Select a source node, sensor key, and target device.';
      setRuleError(msg);
      onNotifyError('Invalid rule', msg);
      return;
    }
    const numericThreshold = Number(threshold);
    if (!threshold.trim() || !Number.isFinite(numericThreshold)) {
      const msg = 'Enter a valid numeric threshold.';
      setRuleError(msg);
      onNotifyError('Invalid rule', msg);
      return;
    }
    setRuleError('');
    const mcu = state.microcontrollers.find((m) => m.id === resolvedMcuId)!;
    const dev = state.devices.find((d) => d.id === resolvedTargetId)!;
    onAddAutomation({
      name: name.trim(),
      enabled: true,
      icon: 'cpu',
      trigger: {
        type: 'virtualPin',
        sourceId: resolvedMcuId,
        sourceLabel: mcu.name,
        pin: pinName.trim(),
        operator,
        threshold: numericThreshold,
      },
      action: {
        type: 'device',
        targetId: resolvedTargetId,
        targetLabel: dev.name,
        value: targetOn,
      },
    });
    setName('');
    setPinName('');
    setCreatingRule(false);
  };

  const toggleSceneDevice = (id: string) => {
    setSceneDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleCreateScene = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sceneName.trim()) {
      const msg = 'Scene name required.';
      setSceneError(msg);
      onNotifyError('Invalid scene', msg);
      return;
    }
    if (sceneDeviceIds.length === 0) {
      const msg = 'Select at least one device for this scene.';
      setSceneError(msg);
      onNotifyError('Invalid scene', msg);
      return;
    }
    setSceneError('');
    onAddScene({
      name: sceneName.trim(),
      accent: sceneAccent,
      icon: sceneIcon,
      actions: sceneDeviceIds.map((id) => ({
        targetType: 'device',
        targetId: id,
        value: scenePowerOn,
      })),
    });
    setSceneName('');
    setSceneDeviceIds([]);
    setCreatingScene(false);
  };

  const inputClass =
    'px-3.5 py-2 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink';

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">
          Automations
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCreatingScene((v) => !v);
              setCreatingRule(false);
              setSceneError('');
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow"
          >
            <Plus className="w-3.5 h-3.5" /> New Scene
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingRule((v) => !v);
              setCreatingScene(false);
              setRuleError('');
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> New Rule
          </button>
        </div>
      </div>

      {creatingScene && (
        <form onSubmit={handleCreateScene} className="rk-card p-5 space-y-3" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              aria-label="Scene name"
              aria-invalid={Boolean(sceneError)}
              value={sceneName}
              onChange={(e) => setSceneName(e.target.value)}
              placeholder="Scene name"
              className={`${inputClass} ${sceneError ? 'border-error' : ''}`}
            />
            <select
              aria-label="Scene icon"
              value={sceneIcon}
              onChange={(e) => setSceneIcon(e.target.value as Scene['icon'])}
              className={inputClass}
            >
              <option value="sun">Sun</option>
              <option value="moon">Moon</option>
              <option value="shield">Shield</option>
              <option value="briefcase">Work</option>
              <option value="film">Media</option>
            </select>
            <select
              aria-label="Scene accent"
              value={sceneAccent}
              onChange={(e) => setSceneAccent(e.target.value as WidgetAccent)}
              className={inputClass}
            >
              <option value="emerald">Green</option>
              <option value="amber">Amber</option>
              <option value="blue">Sage</option>
              <option value="coral">Coral</option>
              <option value="purple">Purple</option>
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink-muted">
                Target Devices
              </span>
              <button
                type="button"
                onClick={() => setScenePowerOn((v) => !v)}
                className="px-3 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-[11px] font-semibold text-ink"
              >
                Action: {scenePowerOn ? 'Turn ON' : 'Turn OFF'}
              </button>
            </div>
            {state.devices.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No devices synced yet. Connect a Core or add devices first.
              </p>
            ) : (
              <>
                <input
                  type="search"
                  value={sceneDeviceQuery}
                  onChange={(event) => setSceneDeviceQuery(event.target.value)}
                  placeholder="Search devices..."
                  aria-label="Search scene devices"
                  className={`w-full ${inputClass}`}
                />
                {visibleSceneDevices.length === 0 ? (
                  <p className="text-xs text-ink-muted">No matching devices.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {visibleSceneDevices.map((dev) => {
                      const picked = sceneDeviceIds.includes(dev.id);
                      return (
                        <button
                          key={dev.id}
                          type="button"
                          onClick={() => toggleSceneDevice(dev.id)}
                          className={`px-3 py-1.5 rounded-full text-[11px] font-medium transition-colors ${
                            picked
                              ? 'border border-selected-border bg-selected text-ink'
                              : 'bg-surface-subtle text-ink-muted border border-border-strong'
                          }`}
                        >
                          {dev.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                {sceneFilteredDevices.length > MAX_DEVICE_CHOICES && (
                  <p className="text-[11px] text-ink-muted">
                    Showing first {MAX_DEVICE_CHOICES} of {sceneFilteredDevices.length} devices. Search to narrow.
                  </p>
                )}
                {sceneDeviceIds.length > 0 && (
                  <p className="text-[11px] text-ink-muted">{sceneDeviceIds.length} selected</p>
                )}
              </>
            )}
          </div>

          {sceneError && (
            <p role="alert" className="text-xs text-error font-medium">
              {sceneError}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={state.devices.length === 0}
              className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-40"
            >
              Save Scene
            </button>
          </div>
        </form>
      )}

      {creatingRule && (
        <form onSubmit={handleCreateRule} className="rk-card p-5 space-y-3" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              aria-label="Rule name"
              aria-invalid={Boolean(ruleError)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rule name"
              className={`${inputClass} ${ruleError ? 'border-error' : ''}`}
            />
            <select
              value={resolvedMcuId}
              onChange={(e) => setMcuId(e.target.value)}
              aria-label="Source node"
              className={inputClass}
            >
              {state.microcontrollers.length === 0 ? (
                <option value="">No nodes available</option>
              ) : (
                state.microcontrollers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))
              )}
            </select>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                type="text"
                value={pinName}
                onChange={(e) => setPinName(e.target.value)}
                placeholder="Sensor key (e.g. CO2)"
                className={`w-28 min-w-0 flex-1 ${inputClass}`}
              />
              <select
                value={operator}
                onChange={(e) => setOperator(e.target.value as '>' | '<' | '==')}
                aria-label="Operator"
                className={inputClass}
              >
                <option value=">">&gt;</option>
                <option value="<">&lt;</option>
                <option value="==">==</option>
              </select>
              <input
                type="number"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                aria-label="Threshold"
                className={`w-20 min-w-[64px] ${inputClass}`}
              />
            </div>
          </div>

          {ruleError && (
            <p role="alert" className="text-xs text-error font-medium">
              {ruleError}
            </p>
          )}

          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2 sm:flex-initial">
              {state.devices.length > 0 && (
                <input
                  type="search"
                  value={ruleDeviceQuery}
                  onChange={(event) => setRuleDeviceQuery(event.target.value)}
                  placeholder="Search target devices..."
                  aria-label="Search target devices"
                  className={`w-full sm:w-64 ${inputClass}`}
                />
              )}
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <select
                  value={resolvedTargetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  aria-label="Target device"
                  className={`min-w-0 flex-1 sm:flex-initial ${inputClass}`}
                >
                  {state.devices.length === 0 ? (
                    <option value="">No devices available</option>
                  ) : ruleDeviceChoices.length === 0 ? (
                    <option value="">No matching devices</option>
                  ) : (
                    ruleDeviceChoices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  onClick={() => setTargetOn((v) => !v)}
                  className="px-3 py-2 rounded-xl bg-secondary hover:bg-secondary-hover text-xs font-semibold shrink-0"
                >
                  {targetOn ? 'Turn ON' : 'Turn OFF'}
                </button>
              </div>
              {ruleFilteredDevices.length > MAX_DEVICE_CHOICES && (
                <p className="text-[11px] text-ink-muted">
                  Showing first {MAX_DEVICE_CHOICES} of {ruleFilteredDevices.length} devices. Search to narrow.
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={state.microcontrollers.length === 0 || state.devices.length === 0}
              className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0 disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Scenes Strip */}
      <section aria-label="Scenes" className="space-y-2.5">
        <h2 className="text-sm font-semibold text-ink">Scenes</h2>
        {state.scenes.length === 0 ? (
          <div className="rk-card p-6 text-center text-xs text-ink-muted">
            No scenes created yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {visibleScenes.map((scene) => (
              <div key={scene.id} className="rk-card rk-card-hover p-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Sparkles className="w-4 h-4 text-accent shrink-0" />
                  <span className="text-sm font-semibold text-ink truncate">
                    {scene.name}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onRunScene(scene.id)}
                    className="text-xs font-semibold text-accent px-2.5 py-1 rounded-full hover:bg-success-bg"
                  >
                    Run
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete scene ${scene.name}? This action cannot be undone.`)) {
                        onDeleteScene(scene.id);
                      }
                    }}
                    aria-label={`Delete scene ${scene.name}`}
                    className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <Pagination
          page={scenePagination.page}
          pageCount={scenePagination.pageCount}
          pageSize={scenePagination.pageSize}
          totalItems={state.scenes.length}
          pageSizeOptions={SCENE_PAGE_SIZES}
          onPageChange={scenePagination.setPage}
          onPageSizeChange={scenePagination.setPageSize}
          className="pt-1"
        />
      </section>

      {/* Rules List */}
      <section aria-label="Rules" className="space-y-2.5">
        <h2 className="text-sm font-semibold text-ink">Rules</h2>
        {state.automations.length === 0 ? (
          <div className="rk-card p-8 text-center text-xs text-ink-muted">
            No automation rules yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleRules.map((rule) => (
              <div key={rule.id} className="rk-card rk-card-hover p-5 flex flex-col justify-between gap-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink truncate">
                      {rule.name}
                    </div>
                    <div className="text-xs text-ink-muted mt-0.5 truncate">
                      {rule.trigger.sourceLabel} {rule.trigger.pin} {rule.trigger.operator}{' '}
                      {String(rule.trigger.threshold)} → {rule.action.targetLabel}{' '}
                      {rule.action.value === false || rule.action.value === 0 ||
                      (typeof rule.action.value === 'string' && ['false', 'off', '0', ''].includes(rule.action.value.trim().toLowerCase()))
                        ? 'OFF'
                        : 'ON'}
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={rule.enabled}
                    onChange={() => onToggleAutomation(rule.id)}
                    ariaLabel={`Toggle ${rule.name}`}
                    size="sm"
                  />
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-border">
                  <button
                    type="button"
                    onClick={() => onTestRunAutomation(rule.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent"
                  >
                    <Play className="w-3.5 h-3.5" /> Test
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete automation ${rule.name}? This action cannot be undone.`)) {
                        onDeleteAutomation(rule.id);
                      }
                    }}
                    aria-label={`Delete ${rule.name}`}
                    className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <Pagination
          page={rulePagination.page}
          pageCount={rulePagination.pageCount}
          pageSize={rulePagination.pageSize}
          totalItems={state.automations.length}
          pageSizeOptions={RULE_PAGE_SIZES}
          onPageChange={rulePagination.setPage}
          onPageSizeChange={rulePagination.setPageSize}
          className="pt-1"
        />
      </section>
    </div>
  );
};
