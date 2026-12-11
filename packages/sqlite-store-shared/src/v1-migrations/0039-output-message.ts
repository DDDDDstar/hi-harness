import { OUTPUT_MESSAGE_INDEX_SQL } from '../schema.js';

export const outputMessageMigration = {
  version: 39,
  name: 'output-written-message',
  sql: OUTPUT_MESSAGE_INDEX_SQL,
} as const;
