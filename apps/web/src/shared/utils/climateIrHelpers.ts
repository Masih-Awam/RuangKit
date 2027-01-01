import {
  CLIMATE_IR_FANS,
  CLIMATE_IR_MODES,
  type ClimateIrFan,
  type ClimateIrMode,
  type ClimateIrState,
  type TuyaIrCode,
} from '@ruangkit/contracts';

export interface MappedClimateCode {
  code: TuyaIrCode;
  state: ClimateIrState;
}

export function climateTupleKey(state: ClimateIrState): string {
  if (state.power === 'off') return 'off';
  return `on|${state.mode ?? '-'}|${state.tempC ?? '-'}|${state.fan ?? '-'}|${state.swing ?? '-'}`;
}

export function formatClimateCommandName(state: ClimateIrState): string {
  if (state.power === 'off') return 'AC Off';
  const parts = ['AC'];
  if (state.mode) parts.push(state.mode[0].toUpperCase() + state.mode.slice(1));
  if (typeof state.tempC === 'number') parts.push(`${state.tempC}C`);
  if (state.fan) parts.push(state.fan[0].toUpperCase() + state.fan.slice(1));
  if (state.swing === 'on') parts.push('Swing');
  return parts.join(' ').slice(0, 64);
}

export function formatClimateStateLabel(state: ClimateIrState): string {
  if (state.power === 'off') return 'Off';
  const parts: string[] = [];
  if (state.mode) parts.push(state.mode[0].toUpperCase() + state.mode.slice(1));
  if (typeof state.tempC === 'number') parts.push(`${state.tempC}°C`);
  if (state.fan) parts.push(state.fan[0].toUpperCase() + state.fan.slice(1));
  if (state.swing === 'on') parts.push('Swing');
  return parts.length > 0 ? parts.join(' · ') : 'On';
}

export function getMappedClimateCodes(codes: TuyaIrCode[]): MappedClimateCode[] {
  return codes
    .filter((code): code is TuyaIrCode & { climateState: ClimateIrState } =>
      Boolean(code.climateState)
    )
    .map((code) => ({ code, state: code.climateState }));
}

export function resolveSparseClimateControls(
  codes: TuyaIrCode[],
  selected: ClimateIrState | null
) {
  const mapped = getMappedClimateCodes(codes);
  const offEntry = mapped.find((entry) => entry.state.power === 'off');
  const onEntries = mapped.filter((entry) => entry.state.power === 'on');

  const active =
    selected && mapped.some((entry) => climateTupleKey(entry.state) === climateTupleKey(selected))
      ? selected
      : onEntries[0]?.state ?? offEntry?.state ?? null;

  const availableModes = CLIMATE_IR_MODES.filter((mode) =>
    onEntries.some((entry) => entry.state.mode === mode)
  );

  const modeFiltered = active?.mode
    ? onEntries.filter((entry) => entry.state.mode === active.mode)
    : onEntries;

  const availableFans = CLIMATE_IR_FANS.filter((fan) =>
    modeFiltered.some((entry) => entry.state.fan === fan)
  );

  const tempFiltered = modeFiltered.filter((entry) =>
    active?.fan ? entry.state.fan === active.fan : true
  );
  const availableTemps = Array.from(
    new Set(
      tempFiltered
        .map((entry) => entry.state.tempC)
        .filter((temp): temp is number => typeof temp === 'number' && Number.isFinite(temp))
    )
  ).sort((a, b) => a - b);

  const currentTempIndex =
    typeof active?.tempC === 'number' ? availableTemps.indexOf(active.tempC) : -1;
  const prevTemp = currentTempIndex > 0 ? availableTemps[currentTempIndex - 1] : undefined;
  const nextTemp =
    currentTempIndex >= 0 && currentTempIndex < availableTemps.length - 1
      ? availableTemps[currentTempIndex + 1]
      : undefined;

  const findExact = (target: ClimateIrState): MappedClimateCode | undefined =>
    mapped.find((entry) => climateTupleKey(entry.state) === climateTupleKey(target));

  const pickForMode = (mode: ClimateIrMode): MappedClimateCode | undefined => {
    const candidates = onEntries.filter((entry) => entry.state.mode === mode);
    if (candidates.length === 0) return undefined;
    return (
      candidates.find(
        (entry) => entry.state.tempC === active?.tempC && entry.state.fan === active?.fan
      ) ??
      candidates.find((entry) => entry.state.tempC === active?.tempC) ??
      candidates[0]
    );
  };

  const pickForFan = (fan: ClimateIrFan): MappedClimateCode | undefined => {
    const candidates = onEntries.filter(
      (entry) => entry.state.fan === fan && (!active?.mode || entry.state.mode === active.mode)
    );
    if (candidates.length === 0) return undefined;
    return (
      candidates.find((entry) => entry.state.tempC === active?.tempC) ?? candidates[0]
    );
  };

  const pickForTemp = (tempC: number): MappedClimateCode | undefined => {
    return (
      onEntries.find(
        (entry) =>
          entry.state.tempC === tempC &&
          (!active?.mode || entry.state.mode === active.mode) &&
          (!active?.fan || entry.state.fan === active.fan)
      ) ??
      onEntries.find(
        (entry) =>
          entry.state.tempC === tempC && (!active?.mode || entry.state.mode === active.mode)
      )
    );
  };

  return {
    mapped,
    offEntry,
    onEntries,
    active,
    availableModes,
    availableFans,
    availableTemps,
    prevTemp,
    nextTemp,
    findExact,
    pickForMode,
    pickForFan,
    pickForTemp,
  };
}
