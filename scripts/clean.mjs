#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const target of [
  'apps/web/dist',
  'apps/web/.tsbuild',
  'apps/server/.tsbuild',
  'coverage',
  'packages/contracts/dist',
  'packages/contracts/.tsbuild',
]) {
  fs.rmSync(path.join(root, target), { recursive: true, force: true });
}
