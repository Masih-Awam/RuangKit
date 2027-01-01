import type { SqlMigration } from '../PostgresDatabase.ts';
import { migration001InitialSchema } from './001_initial_schema.ts';
import { migration002TimescaleHistory } from './002_timescale_history.ts';
import { migration003HistorySelectionRevision } from './003_history_selection_revision.ts';
import { migration004CoreLogsMetadata } from './004_core_logs_metadata.ts';
import { migration005SessionFamilyId } from './005_session_family_id.ts';
import { migration006NexusSsoWorkspaces } from './006_nexus_sso_workspaces.ts';
import { migration007ObservabilityTables } from './007_observability_tables.ts';

export const ALL_MIGRATIONS: SqlMigration[] = [
  migration001InitialSchema,
  migration002TimescaleHistory,
  migration003HistorySelectionRevision,
  migration004CoreLogsMetadata,
  migration005SessionFamilyId,
  migration006NexusSsoWorkspaces,
  migration007ObservabilityTables,
];
