import { nowIso, type ActivityBadgeTone, type ActivityLog, type AppState, type CommandFeedbackSummary } from '@ruangkit/contracts';

/**
 * Records transport submission vs skipped/failed targets without mutating observed device state.
 * Shared across device, group, scene and rule command paths (domain layer, no feature edges).
 */
export function applyCommandFeedback(
  state: AppState,
  summary: CommandFeedbackSummary,
  targetLabel: string
): AppState {
  const unknown = summary.unknown ?? 0;
  const failedAll = summary.submitted === 0 && summary.failed > 0 && unknown === 0;
  const unknownAll = summary.submitted === 0 && unknown > 0 && summary.failed === 0;
  const statusLabel = failedAll
    ? 'Failed'
    : unknownAll
      ? 'Unknown'
      : summary.failed > 0 || summary.skipped > 0 || unknown > 0
        ? `Partial (${summary.submitted} sent, ${summary.skipped} skipped, ${summary.failed} failed${unknown > 0 ? `, ${unknown} unknown` : ''})`
        : `Submitted (${summary.submitted} sent)`;
  const badgeTone: ActivityBadgeTone = failedAll ? 'red' : (summary.failed > 0 || unknown > 0) ? 'yellow' : 'blue';
  const log: ActivityLog = {
    id: `log-${crypto.randomUUID()}`,
    timestamp: nowIso(),
    deviceOrPlace: targetLabel,
    roomName: 'Workspace',
    source: 'Command',
    sourceDetail: summary.details?.slice(0, 3).join(' · ') || summary.action,
    statusLabel,
    badgeTone,
    traceparent: summary.traceparent,
  };
  return {
    ...state,
    lastCommandFeedback: summary,
    activityLogs: [log, ...state.activityLogs].slice(0, 60),
  };
}
