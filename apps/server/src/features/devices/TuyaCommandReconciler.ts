import type { AppState, CoreCommandSubmission } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import { reconcileTuyaCommandFromJournal } from '../../domain/tuyaCanonicalControl.ts';

export interface PendingTuyaCommandRef {
  deviceId: string;
  coreId: string;
  commandId: string;
}

export interface TuyaJournalUpdate {
  deviceId: string;
  journal: CoreCommandSubmission;
}

const MAX_RECONCILE_PER_SYNC = 32;

export function listPendingTuyaCommands(
  state: AppState,
  coreId?: string
): PendingTuyaCommandRef[] {
  const output: PendingTuyaCommandRef[] = [];
  for (const device of state.devices) {
    const command = device.tuyaCommand;
    if (!command?.pending || !command.id || !device.coreId) continue;
    if (coreId && device.coreId !== coreId) continue;
    if (device.protocol !== 'tuya_local' && device.protocol !== 'tuya_cloud') continue;
    output.push({ deviceId: device.id, coreId: device.coreId, commandId: command.id });
    if (output.length >= MAX_RECONCILE_PER_SYNC) break;
  }
  return output;
}

export async function readTuyaJournalUpdates(
  pending: PendingTuyaCommandRef[],
  resolveClient: (coreId: string) => IRuangKitCoreClient | undefined,
  traceparent: string
): Promise<TuyaJournalUpdate[]> {
  const updates: TuyaJournalUpdate[] = [];
  for (const entry of pending.slice(0, MAX_RECONCILE_PER_SYNC)) {
    const client = resolveClient(entry.coreId);
    if (!client || typeof client.getCommandStatus !== 'function') continue;
    try {
      const journal = await client.getCommandStatus(entry.commandId, traceparent);
      if (!journal || journal.id !== entry.commandId) continue;
      updates.push({ deviceId: entry.deviceId, journal });
    } catch {
      // Local journal reconciliation is best-effort and never triggers vendor traffic.
    }
  }
  return updates;
}

export function applyTuyaJournalUpdates(
  state: AppState,
  updates: TuyaJournalUpdate[]
): AppState {
  let next = state;
  for (const update of updates) {
    next = reconcileTuyaCommandFromJournal(next, update.deviceId, update.journal);
  }
  return next;
}
