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

  const findExact = (target: ClimateIrState): MappedClimateCode | undefined =>
    mapped.find((entry) => climateTupleKey(entry.state) === climateTupleKey(target));

  // Direct controls strictly preserve all other dimensions — zero silent fallbacks.
  const baseOn: ClimateIrState | null =
    active && active.power === 'on' ? active : onEntries[0]?.state ?? null;

  const availableModes = baseOn
    ? CLIMATE_IR_MODES.filter((mode) => Boolean(findExact({ ...baseOn, power: 'on', mode })))
    : [];

  const availableFans = baseOn
    ? CLIMATE_IR_FANS.filter((fan) => Boolean(findExact({ ...baseOn, power: 'on', fan })))
    : [];

  const availableTemps = baseOn
    ? Array.from(
        new Set(
          onEntries
            .filter(
              (entry) =>
                entry.state.mode === baseOn.mode &&
                entry.state.fan === baseOn.fan &&
                entry.state.swing === baseOn.swing &&
                typeof entry.state.tempC === 'number'
            )
            .map((entry) => entry.state.tempC as number)
        )
      ).sort((a, b) => a - b)
    : [];

  const currentTempIndex =
    baseOn && typeof baseOn.tempC === 'number' ? availableTemps.indexOf(baseOn.tempC) : -1;
  const prevTemp = currentTempIndex > 0 ? availableTemps[currentTempIndex - 1] : undefined;
  const nextTemp =
    currentTempIndex >= 0 && currentTempIndex < availableTemps.length - 1
      ? availableTemps[currentTempIndex + 1]
      : undefined;

  const pickForMode = (mode: ClimateIrMode): MappedClimateCode | undefined =>
    baseOn ? findExact({ ...baseOn, power: 'on', mode }) : undefined;

  const pickForFan = (fan: ClimateIrFan): MappedClimateCode | undefined =>
    baseOn ? findExact({ ...baseOn, power: 'on', fan }) : undefined;

  const pickForTemp = (tempC: number): MappedClimateCode | undefined =>
    baseOn ? findExact({ ...baseOn, power: 'on', tempC }) : undefined;

  return {
    mapped,
    presets: onEntries,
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
