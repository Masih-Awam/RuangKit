import React, { useState } from 'react';
import { Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { AppState, AutomationRule, Scene, WidgetAccent } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';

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

  const resolvedMcuId =
    mcuId && state.microcontrollers.some((m) => m.id === mcuId)
      ? mcuId
      : (state.microcontrollers[0]?.id ?? '');
  const resolvedTargetId =
    targetId && state.devices.some((d) => d.id === targetId)
      ? targetId
      : (state.devices.find((d) => d.commandTopic)?.id ?? state.devices[0]?.id ?? '');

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
    'px-3.5 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]';

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-semibold text-[#142217] dark:text-[#EEF4EF] tracking-[-0.015em]">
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
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white dark:bg-[#161E1A] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold rk-pill-shadow"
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
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold"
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
              className={`${inputClass} ${sceneError ? 'border-[#D9482B]' : ''}`}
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
              <span className="text-xs font-semibold text-[#556358] dark:text-[#98A69B]">
                Target Devices
              </span>
              <button
                type="button"
                onClick={() => setScenePowerOn((v) => !v)}
                className="px-3 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[11px] font-semibold text-[#142217] dark:text-[#EEF4EF]"
              >
                Action: {scenePowerOn ? 'Turn ON' : 'Turn OFF'}
              </button>
            </div>
            {state.devices.length === 0 ? (
              <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
                No devices synced yet. Connect a Core or add devices first.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                {state.devices.map((dev) => {
                  const picked = sceneDeviceIds.includes(dev.id);
                  return (
                    <button
                      key={dev.id}
                      type="button"
                      onClick={() => toggleSceneDevice(dev.id)}
                      className={`px-3 py-1.5 rounded-full text-[11px] font-medium transition-colors ${
                        picked
                          ? 'bg-[#559129] text-white'
                          : 'bg-[#F4F7F4] dark:bg-[#1E2822] text-[#556358] dark:text-[#98A69B] border border-[#DCE5DD] dark:border-[#2A362F]'
                      }`}
                    >
                      {dev.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {sceneError && (
            <p role="alert" className="text-xs text-[#D9482B] font-medium">
              {sceneError}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={state.devices.length === 0}
              className="px-4 py-2 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold disabled:opacity-40"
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
              className={`${inputClass} ${ruleError ? 'border-[#D9482B]' : ''}`}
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
            <p role="alert" className="text-xs text-[#D9482B] font-medium">
              {ruleError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 sm:flex-initial">
              <select
                value={resolvedTargetId}
                onChange={(e) => setTargetId(e.target.value)}
                aria-label="Target device"
                className={`min-w-0 flex-1 sm:flex-initial ${inputClass}`}
              >
                {state.devices.length === 0 ? (
                  <option value="">No devices available</option>
                ) : (
                  state.devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                onClick={() => setTargetOn((v) => !v)}
                className="px-3 py-2 rounded-xl bg-[#EFF4F0] dark:bg-[#232F28] text-xs font-semibold shrink-0"
              >
                {targetOn ? 'Turn ON' : 'Turn OFF'}
              </button>
            </div>
            <button
              type="submit"
              disabled={state.microcontrollers.length === 0 || state.devices.length === 0}
              className="px-4 py-2 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold shrink-0 disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Scenes Strip */}
      <section className="space-y-2.5">
        <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Scenes</h2>
        {state.scenes.length === 0 ? (
          <div className="rk-card p-6 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
            No scenes created yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {state.scenes.map((scene) => (
              <div key={scene.id} className="rk-card rk-card-hover p-4 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onRunScene(scene.id)}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                >
                  <Sparkles className="w-4 h-4 text-[#559129] dark:text-[#8CE63C] shrink-0" />
                  <span className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                    {scene.name}
                  </span>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onRunScene(scene.id)}
                    className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] px-2.5 py-1 rounded-full hover:bg-[#E5F4DE] dark:hover:bg-[#1E3317]"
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
                    className="w-7 h-7 rounded-full text-[#9AA79D] dark:text-[#66756A] hover:text-[#D9482B] flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Rules List */}
      <section className="space-y-2.5">
        <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Rules</h2>
        {state.automations.length === 0 ? (
          <div className="rk-card p-8 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
            No automation rules yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {state.automations.map((rule) => (
              <div key={rule.id} className="rk-card rk-card-hover p-5 flex flex-col justify-between gap-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                      {rule.name}
                    </div>
                    <div className="text-xs text-[#6C796F] dark:text-[#98A69B] mt-0.5 truncate">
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

                <div className="flex items-center justify-between pt-2 border-t border-[#E3EAE4] dark:border-[#2A362F]">
                  <button
                    type="button"
                    onClick={() => onTestRunAutomation(rule.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#559129] dark:text-[#8CE63C]"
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
                    className="w-7 h-7 rounded-full text-[#9AA79D] dark:text-[#66756A] hover:text-[#D9482B] flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
