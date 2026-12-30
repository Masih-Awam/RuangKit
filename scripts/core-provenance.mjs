#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertValidCoreProvenance,
  computeCoreInputDigest,
  verifyCoreProvenance,
  writeCoreProvenance,
} from './lib/core-provenance.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!['build', 'verify', 'digest'].includes(command)) {
    throw new Error('Usage: core-provenance.mjs <build|verify|digest> --binary PATH [--root PATH] [--profile debug|release] [--target TRIPLE] [--features a,b] [--output PATH] [--provenance PATH]');
  }
  const options = { command, root: process.cwd() };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    const value = rest[index + 1];
    if (!value) throw new Error(`${arg} requires a value`);
    index += 1;
    if (arg === '--root') options.root = path.resolve(value);
    else if (arg === '--binary') options.binary = path.resolve(value);
    else if (arg === '--profile') options.profile = value;
    else if (arg === '--target') options.target = value;
    else if (arg === '--features') options.features = value.split(',').map((item) => item.trim()).filter(Boolean);
    else if (arg === '--output') options.output = path.resolve(value);
    else if (arg === '--provenance') options.provenancePath = path.resolve(value);
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (command !== 'digest' && !options.binary) throw new Error('--binary is required');
  return options;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  try {
    if (options.command === 'digest') {
      const digest = computeCoreInputDigest(options.root);
      console.log(JSON.stringify(digest));
    } else if (options.command === 'build') {
      const result = writeCoreProvenance(options.root, options.binary, options);
      console.log(`Wrote provenance ${result.output}`);
      console.log(JSON.stringify(result.manifest));
    } else {
      const result = verifyCoreProvenance(options.root, options.binary, {
        provenancePath: options.provenancePath,
      });
      if (result.errors.length > 0) {
        console.error(`Core provenance verification failed:\n- ${result.errors.join('\n- ')}`);
        process.exit(1);
      }
      assertValidCoreProvenance(options.root, options.binary, {
        provenancePath: options.provenancePath,
      });
      console.log(`Core provenance verified: ${result.provenancePath}`);
      console.log(JSON.stringify(result.manifest));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
