import type {
  AppState,
  CoreConsoleResult,
  CoreDbInspection,
  CoreLogModule,
  ProblemDetail,
  WsClientAction,
} from '@ruangkit/contracts';
import type { WsConnectionStatus } from '../../shared/infrastructure/wsClient.ts';

export interface HardwareHubViewProps {
  state: AppState;
  onUpdateVirtualPin: (mcuId: string, pinName: string, value: number | boolean | string) => void;
  onPublishMqtt: (topic: string, payload: Record<string, unknown>, coreId?: string) => void;
  onConfigureMqtt: () => void;
  onSelectCore: (coreId: string) => void;
  onAddCore: () => void;
  onConfigureCore: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onClearCoreLogs: (coreId?: string) => void;
  onInspectCoreDb: (
    coreId: string,
    table?: string,
    limit?: number,
    signal?: AbortSignal
  ) => Promise<CoreDbInspection | null>;
  onRunCoreConsole: (coreId: string, command: string, signal?: AbortSignal) => Promise<CoreConsoleResult | null>;
  onStartPermitJoin: (coreId?: string) => void;
  onOpenProvision: () => void;
  onOpenAddWidget: () => void;
  onNotifyError: (title: string, message?: string) => void;
}
export type HubSubTab = 'stream' | 'core' | 'nodes' | 'map';

export interface WsCommandResult {
  seq: number;
  action: WsClientAction;
  traceparent: string;
  ok: boolean;
  problem?: ProblemDetail;
}

export const COMMAND_PENDING_TIMEOUT_MS = 12_000;

export type { WsConnectionStatus };
