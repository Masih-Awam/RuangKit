import type { SqlMigration } from '../PostgresDatabase.ts';
import { migration001InitialSchema } from './001_initial_schema.ts';
import { migration002TimescaleHistory } from './002_timescale_history.ts';

export const ALL_MIGRATIONS: SqlMigration[] = [
  migration001InitialSchema,
  migration002TimescaleHistory,
];
