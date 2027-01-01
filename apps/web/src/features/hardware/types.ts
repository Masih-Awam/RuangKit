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
  onNotifyError: (title: string, message?: string) => void;
  onOpenConnections?: () => void;
  onOpenObservability?: () => void;
}
export type HubSubTab = 'overview' | 'hardware' | 'map' | 'advanced';
export type HubAdvancedPane = 'stream' | 'logs' | 'console' | 'db';

export type { WsCommandResult } from '../../shared/session/commandResult.ts';

export const COMMAND_PENDING_TIMEOUT_MS = 30_000;

export type { WsConnectionStatus };
