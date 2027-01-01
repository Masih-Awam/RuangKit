import type { ActivityLog } from './iot.ts';

export type HistorySourceKind = 'sensor' | 'energy';

export interface HistorySelectionEntryInput {
  targetType: 'device' | 'virtualPin';
  targetId: string;
  propertyKey: string;
  endpoint?: string;
}

export interface DashboardHistorySourceDto {
  sourceKey: string;
  targetType: 'device' | 'virtualPin';
  coreId: string;
  adapterMode: string;
  targetId: string;
  propertyKey: string;
  endpoint: string;
  unit: string;
  kind: HistorySourceKind;
}

export interface HistorySelectionResponse {
  revision: number;
  sources: DashboardHistorySourceDto[];
}

export interface HistoryEnergyMeterDto {
  sourceKey: string;
  deviceId: string;
  deviceName: string;
  unit: string;
}

export interface HistoryEnergyPointDto {
  bucketKey: string;
  timestamp: string;
  sourceKey: string;
  avgWatt: number | null;
  minWatt: number | null;
  maxWatt: number | null;
  lastWatt: number | null;
  kwhDelta: number | null;
  sampleCount: number;
  hasReset: boolean;
  hasGap: boolean;
}

export interface HistoryEnergyResponse {
  from: string;
  to: string;
  bucket: 'hour' | 'day';
  meters: HistoryEnergyMeterDto[];
  summary: {
    avgWatt: number | null;
    peakWatt: number | null;
    totalKwh: number | null;
    hasGap: boolean;
    hasReset: boolean;
  };
  series: HistoryEnergyPointDto[];
}

export interface HistorySensorPointDto {
  bucketTimeIso: string;
  sourceKey: string;
  valueAvg: number | null;
  valueMin: number | null;
  valueMax: number | null;
  valueLast: number | null;
  sampleCount: number;
  unit: string;
}

export interface HistorySensorResponse {
  from: string;
  to: string;
  sources: DashboardHistorySourceDto[];
  series: HistorySensorPointDto[];
}

export interface HistoryActivityResponse {
  items: ActivityLog[];
  total: number;
  page: number;
  pageSize: number;
  nextCursor?: string | null;
}
