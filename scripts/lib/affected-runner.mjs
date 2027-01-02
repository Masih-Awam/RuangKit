import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TEST_TASK_PROJECTS = {
  'web:test': { project: 'web', prefix: 'apps/web/' },
  'server:test': { project: 'server', prefix: 'apps/server/' },
  'contracts:test': { project: 'contracts', prefix: 'packages/contracts/' },
};

const WRITE_GROUPS = {
  'web:lint': 'web-tsbuild',
  'web:build': 'web-tsbuild',
  'server:lint': 'server-tsbuild',
  'server:build': 'server-tsbuild',
};

export function resolveTaskExecution(task, plan, taskCommandFn, options) {
  const baseDef = taskCommandFn(task);
  if (!baseDef) return null;
  const projectInfo = TEST_TASK_PROJECTS[task];
  if (!options.scopedTests || !projectInfo) return baseDef;

  const changedFiles = (plan.decisions || []).map((d) => d.path);
  const contractsChanged = changedFiles.some((f) => f.startsWith('packages/contracts/'));
  const pkgFiles = changedFiles.filter((f) => f.startsWith(projectInfo.prefix));
  const unsafeForRelated =
    plan.full ||
    contractsChanged ||
    pkgFiles.length === 0 ||
    pkgFiles.some(
      (f) =>
        f.endsWith('/setup.ts') ||
        f.endsWith('tsconfig.json') ||
        f.endsWith('tsconfig.test.json') ||
        f.endsWith('package.json') ||
        !fs.existsSync(path.resolve(options.root, f))
    );

  const hasContractsBuild = plan.selected?.has('contracts:build');
  const args = ['scripts/run-tests.mjs', projectInfo.project];
  if (hasContractsBuild) args.push('--skip-contracts-build');
  if (!unsafeForRelated) {
    for (const file of pkgFiles) args.push('--related', file);
  }
  return { cmd: ['node', ...args], cwd: '.' };
}

function runCommandAsync(cmd, cwd, env, activeChildren) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(cmd[0], cmd.slice(1), { cwd, stdio: 'inherit', env });
    activeChildren.add(child);
    child.on('error', (error) => {
      activeChildren.delete(child);
      resolve({ status: 1, error, ms: Number(process.hrtime.bigint() - started) / 1e6 });
    });
    child.on('exit', (code, signal) => {
      activeChildren.delete(child);
      const status = code ?? (signal ? 1 : 0);
      resolve({ status, signal, ms: Number(process.hrtime.bigint() - started) / 1e6 });
    });
  });
}

export async function runPlanTasks(plan, taskCommandFn, options) {
  const pending = new Set(plan.tasks);
  const completed = new Set();
  const active = new Map();
  const activeWriteGroups = new Set();
  const activeChildren = new Set();
  const jobs = Math.max(1, options.jobs || 1);
  let failureCode = 0;

  const isReady = (task) => {
    const def = taskCommandFn(task);
    if (!def) return true;
    for (const prereq of def.prereq || []) {
      if (pending.has(prereq) || active.has(prereq)) return false;
      if (plan.selected?.has(prereq) && !completed.has(prereq)) return false;
    }
    const group = WRITE_GROUPS[task];
    if (group && activeWriteGroups.has(group)) return false;
    return true;
  };

  while ((pending.size > 0 || active.size > 0) && failureCode === 0) {
    for (const task of [...pending]) {
      if (active.size >= jobs) break;
      if (!isReady(task)) continue;
      pending.delete(task);
      const execDef = resolveTaskExecution(task, plan, taskCommandFn, options);
      if (!execDef) {
        completed.add(task);
        continue;
      }
      const group = WRITE_GROUPS[task];
      if (group) activeWriteGroups.add(group);
      console.log(`RUN ${task}: ${execDef.cmd.join(' ')}`);
      const promise = runCommandAsync(
        execDef.cmd,
        path.resolve(options.root, execDef.cwd),
        process.env,
        activeChildren
      ).then((res) => ({ task, group, res }));
      active.set(task, promise);
    }

    if (active.size === 0) break;
    const finished = await Promise.race(active.values());
    active.delete(finished.task);
    if (finished.group) activeWriteGroups.delete(finished.group);
    const { res } = finished;
    if (res.error) {
      console.error(`Failed to start ${finished.task}: ${res.error.message}`);
      failureCode = 1;
      break;
    }
    console.log(`DONE ${finished.task} (exit ${res.status}, ${Math.round(res.ms)}ms)`);
    if (res.status !== 0) {
      failureCode = res.status;
      break;
    }
    completed.add(finished.task);
  }

  if (failureCode !== 0) {
    for (const child of activeChildren) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited children.
      }
    }
  }
  return failureCode;
}
