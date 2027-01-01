import type { SqlMigration } from '../PostgresDatabase.ts';
import { migration001InitialSchema } from './001_initial_schema.ts';
import { migration002TimescaleHistory } from './002_timescale_history.ts';
import { migration003HistorySelectionRevision } from './003_history_selection_revision.ts';

export const ALL_MIGRATIONS: SqlMigration[] = [
  migration001InitialSchema,
  migration002TimescaleHistory,
  migration003HistorySelectionRevision,
];
