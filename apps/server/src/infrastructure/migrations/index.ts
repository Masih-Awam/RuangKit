import type { SqlMigration } from '../PostgresDatabase.js';
import { migration001InitialSchema } from './001_initial_schema.js';

export const ALL_MIGRATIONS: SqlMigration[] = [
  migration001InitialSchema,
];
