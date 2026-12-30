#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCoreArtifact } from './lib/core-build.mjs';
import { computeCoreInputDigest } from './lib/core-build-inputs.mjs';
import { verifyCoreProvenance } from './lib/core-provenance.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!['build', 'verify', 'digest'].includes(command)) {
    throw new Error(
      'Usage: core-provenance.mjs <digest|build|verify> [--root PATH] ... (build: --profile debug|release [--features a,b] [--target TRIPLE] [--artifact-dir PATH]; verify: --binary PATH [--provenance PATH] [--profile debug|release] [--features a,b] [--target TRIPLE])'
    );
  }
  const options = { command, root: process.cwd() };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    const value = rest[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    index += 1;
    if (arg === '--root') options.root = path.resolve(value);
    else if (arg === '--binary') options.binary = path.resolve(value);
    else if (arg === '--profile') options.profile = value;
    else if (arg === '--target') options.target = value;
    else if (arg === '--features') {
      options.features = value.split(',').map((item) => item.trim()).filter(Boolean);
    } else if (arg === '--artifact-dir') options.artifactDir = path.resolve(value);
    else if (arg === '--provenance') options.provenancePath = path.resolve(value);
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (command === 'build') {
    if (options.binary || options.provenancePath) {
      throw new Error('build does not accept --binary or --provenance; the trusted wrapper builds and captures the binary itself');
    }
  } else if (command === 'verify') {
    if (!options.binary) throw new Error('--binary is required for verify');
    if (options.artifactDir) throw new Error('--artifact-dir is only supported for build');
  } else if (
    options.binary ||
    options.artifactDir ||
    options.provenancePath ||
    options.profile ||
    options.target ||
    options.features
  ) {
    throw new Error('digest only accepts --root');
  }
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
      const result = buildCoreArtifact(options.root, {
        profile: options.profile || 'debug',
        features: options.features || [],
        target: options.target,
        artifactDir: options.artifactDir,
      });
      console.log(`Built verified Core artifact: ${result.binaryPath}`);
      console.log(`Provenance: ${result.provenancePath}`);
      console.log(
        JSON.stringify({
          artifactDir: result.artifactDir,
          binaryPath: result.binaryPath,
          provenancePath: result.provenancePath,
          manifest: result.manifest,
        })
      );
    } else {
      const result = verifyCoreProvenance(options.root, options.binary, {
        provenancePath: options.provenancePath,
        expectedProfile: options.profile || 'debug',
        expectedFeatures: options.features || [],
        expectedTarget: options.target,
      });
      if (result.errors.length > 0) {
        console.error(`Core provenance verification failed:\n- ${result.errors.join('\n- ')}`);
        process.exit(1);
      }
      console.log(`Core provenance verified: ${result.provenancePath}`);
      console.log(JSON.stringify(result.manifest));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
