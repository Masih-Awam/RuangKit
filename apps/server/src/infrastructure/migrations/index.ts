import type { SqlMigration } from '../PostgresDatabase.js';
import { migration001InitialSchema } from './001_initial_schema.js';
import { migration002TimescaleHistory } from './002_timescale_history.js';

export const ALL_MIGRATIONS: SqlMigration[] = [
  migration001InitialSchema,
  migration002TimescaleHistory,
];
