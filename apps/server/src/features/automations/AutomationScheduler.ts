import { createTraceparent, extractFullTraceId, extractSpanId, nowIso, type AppState, type AutomationRule } from '@ruangkit/contracts';
import { recordContextSpan, runWithTraceContext } from '../../infrastructure/observability/ObservabilityContext.ts';
import { describeDefinitionIssue, validateSchedule } from '../../domain/automationCatalog.ts';

export interface AutomationSchedulerDeps {
  entries(): Promise<Array<{ userId: string; state: AppState }>>;
  withUserMutation<T>(userId: string, operation: () => Promise<T>): Promise<T>;
  getState(userId: string): Promise<AppState | undefined>;
  setState(userId: string, state: AppState): Promise<void>;
  executeDueRule(
    state: AppState,
    userId: string,
    rule: AutomationRule,
    traceparent: string
  ): Promise<AppState>;
  onState?: (userId: string, state: AppState, traceparent: string) => void;
  now?: () => Date;
  intervalMs?: number;
}

interface ZonedParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
  weekday: number;
  localDate: string;
  localTime: string;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function zonedParts(date: Date, timeZone: string): ZonedParts | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23', weekday: 'short',
    });
    const parts = formatter.formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const weekday = WEEKDAYS.indexOf(get('weekday'));
    const hour = get('hour');
    if (weekday < 0 || hour === '24') return null;
    return {
      year: get('year'), month: get('month'), day: get('day'),
      hour, minute: get('minute'), second: get('second'), weekday,
      localDate: `${get('year')}-${get('month')}-${get('day')}`,
      localTime: `${hour}:${get('minute')}`,
    };
  } catch {
    return null;
  }
}

/** Detects DST forward gaps by round-tripping the intended local wall time. */
function isNonexistentSlot(date: Date, timeZone: string, localDate: string, time: string): boolean {
  const [year, month, day] = localDate.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (!year || !month || !day || hour === undefined || minute === undefined) return true;
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const nowParts = zonedParts(date, timeZone);
  if (!nowParts) return true;
  const nowUtcWall = Date.UTC(
    Number(nowParts.year), Number(nowParts.month) - 1, Number(nowParts.day),
    Number(nowParts.hour), Number(nowParts.minute), Number(nowParts.second)
  );
  const offsetMs = nowUtcWall - date.getTime();
  const candidate = new Date(asUtc - offsetMs);
  const roundTrip = zonedParts(candidate, timeZone);
  return !roundTrip || `${roundTrip.localDate}T${roundTrip.localTime}` !== `${localDate}T${time}`;
}

/** Server-owned bounded scheduler: one interval, no timers per rule, no catch-up bursts. */
export class AutomationScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickRunning = false;
  private stopped = false;
  private readonly now: () => Date;
  private readonly intervalMs: number;

  constructor(private readonly deps: AutomationSchedulerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.intervalMs = deps.intervalMs ?? 15_000;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Bounded single-flight tick; rechecks the due slot at actual execution time. */
  async tick(): Promise<void> {
    if (this.tickRunning || this.stopped) return;
    this.tickRunning = true;
    try {
      for (const { userId } of await this.deps.entries()) {
        if (this.stopped) return;
        try {
          await this.deps.withUserMutation(userId, async () => {
            const state = await this.deps.getState(userId);
            if (!state) return;
            let current = state;
            let touched = false;
            for (const rule of state.automations) {
              if (this.stopped) return;
              if (!rule.enabled || rule.trigger.type !== 'schedule' || !rule.trigger.schedule) continue;
              if (describeDefinitionIssue(state, rule)) continue;
              let schedule;
              try {
                schedule = validateSchedule(rule.trigger.schedule);
              } catch {
                continue;
              }
              // Recheck against the clock at execution time so a delayed tick cannot replay a missed slot.
              const executionNow = this.now();
              const parts = zonedParts(executionNow, schedule.timeZone);
              if (!parts || parts.localTime !== schedule.time || !schedule.days.includes(parts.weekday)) continue;
              const slot = `${parts.localDate}T${schedule.time}`;
              if (rule.lastScheduleSlot === slot) continue;
              if (isNonexistentSlot(executionNow, schedule.timeZone, parts.localDate, schedule.time)) continue;
              // Persist the slot claim before dispatch: at-most-once attempt across restarts.
              current = {
                ...current,
                automations: current.automations.map((item) =>
                  item.id === rule.id ? { ...item, lastScheduleSlot: slot } : item
                ),
              };
              await this.deps.setState(userId, current);
              touched = true;
              try {
                const traceparent = createTraceparent();
                const traceId = extractFullTraceId(traceparent);
                const spanId = extractSpanId(traceparent);
                const startedAt = nowIso();
                const t0 = Date.now();
                let jobStatus: 'ok' | 'error' = 'ok';
                try {
                  current = await runWithTraceContext(
                    { traceId, traceparent, spanId, workspaceId: userId, scope: 'workspace' },
                    () => this.deps.executeDueRule(current, userId, rule, traceparent)
                  );
                } catch (ruleErr) {
                  jobStatus = 'error';
                  throw ruleErr;
                } finally {
                  recordContextSpan({
                    spanId,
                    traceId,
                    traceparent,
                    workspaceId: userId,
                    scope: 'workspace',
                    kind: 'job',
                    name: 'automation.rule.execute',
                    status: jobStatus,
                    startedAt,
                    endedAt: nowIso(),
                    durationMs: Math.max(0, Date.now() - t0),
                    attributes: { ruleId: rule.id },
                  });
                }
                await this.deps.setState(userId, current);
              } catch {
                // A failing rule/workspace must not prevent later rules or workspaces from running.
              }
            }
            if (touched && !this.stopped) this.deps.onState?.(userId, current, createTraceparent());
          });
        } catch {
          // Isolate per-user failures.
        }
      }
    } finally {
      this.tickRunning = false;
    }
  }
}
