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

function hasUncertainScopedTriggers(filePath, root) {
  const normalized = filePath.replace(/\\/g, '/');
  if (
    normalized.endsWith('/setup.ts') ||
    normalized.endsWith('vitest.config.ts') ||
    normalized.endsWith('vitest.config.mts') ||
    normalized.endsWith('tsconfig.json') ||
    normalized.endsWith('tsconfig.test.json') ||
    normalized.endsWith('package.json') ||
    normalized.endsWith('package-lock.json') ||
    normalized.includes('/test/helpers/') ||
    normalized.includes('/test/fixtures/')
  ) {
    return true;
  }
  const abs = path.resolve(root, filePath);
  if (!fs.existsSync(abs)) return true;
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return true;
  }
  if (!stat.isFile()) return true;
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(normalized)) {
    try {
      const content = fs.readFileSync(abs, 'utf8');
      if (/\b(?:import\s*\(|require\s*\(|vi\.mock\s*\()/.test(content)) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function resolveTaskExecution(task, plan, taskCommandFn, options) {
  const baseDef = taskCommandFn(task);
  if (!baseDef) return null;
  const projectInfo = TEST_TASK_PROJECTS[task];
  if (!options.scopedTests || !projectInfo) return baseDef;

  const decisions = plan.decisions || [];
  const changedFiles = decisions.map((d) => d.path);
  const contractsChanged = changedFiles.some((f) => f.startsWith('packages/contracts/'));
  const pkgFiles = changedFiles.filter((f) => f.startsWith(projectInfo.prefix));
  const unsafeForRelated =
    plan.full ||
    contractsChanged ||
    pkgFiles.length === 0 ||
    decisions.some((d) => d.status === 'D' || d.status === 'R') ||
    pkgFiles.some((f) => hasUncertainScopedTriggers(f, options.root));

  const hasContractsBuild = plan.selected?.has('contracts:build');
  const args = ['scripts/run-tests.mjs', projectInfo.project];
  if (hasContractsBuild) args.push('--skip-contracts-build');
  if (!unsafeForRelated) {
    for (const file of pkgFiles) args.push('--related', file);
  }
  return { cmd: ['node', ...args], cwd: '.' };
}

function terminateChildGroup(child, signal) {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fallback to direct child kill if process group no longer exists.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore already-exited child.
  }
}

function runCommandAsync(cmd, cwd, env, activeChildren) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd,
      stdio: 'inherit',
      env,
      detached: process.platform !== 'win32',
    });
    let settled = false;
    const exitPromise = new Promise((resExit) => {
      const finish = (payload) => {
        activeChildren.delete(entry);
        if (!settled) {
          settled = true;
          resolve(payload);
        }
        resExit();
      };
      child.on('error', (error) => {
        finish({ status: 1, error, ms: Number(process.hrtime.bigint() - started) / 1e6 });
      });
      child.on('exit', (code, signal) => {
        const status = code ?? (signal ? 1 : 0);
        finish({ status, signal, ms: Number(process.hrtime.bigint() - started) / 1e6 });
      });
    });
    const entry = { child, exitPromise };
    activeChildren.add(entry);
  });
}

async function stopActiveChildren(activeChildren) {
  const entries = [...activeChildren];
  if (entries.length === 0) return;
  for (const { child } of entries) terminateChildGroup(child, 'SIGTERM');
  const timeout = new Promise((resolve) => setTimeout(resolve, 2000));
  await Promise.race([Promise.all(entries.map((e) => e.exitPromise)), timeout]);
  for (const { child } of [...activeChildren]) {
    terminateChildGroup(child, 'SIGKILL');
  }
  await Promise.all([...activeChildren].map((e) => e.exitPromise));
}

export async function runPlanTasks(plan, taskCommandFn, options) {
  const pending = new Set(plan.tasks);
  const completed = new Set();
  const active = new Map();
  const activeWriteGroups = new Set();
  const activeChildren = new Set();
  const jobs = Math.max(1, options.jobs || 1);
  let failureCode = 0;

  // Fail closed on invalid task definitions or unresolved prerequisites before executing.
  for (const task of pending) {
    const def = taskCommandFn(task);
    if (!def || !Array.isArray(def.cmd) || def.cmd.length === 0) {
      console.error(`Invalid or undefined task definition: ${task}`);
      return 1;
    }
    for (const prereq of def.prereq || []) {
      if (!pending.has(prereq)) {
        console.error(`Task ${task} has unresolved prerequisite: ${prereq}`);
        return 1;
      }
    }
  }

  let abortedSignal = null;
  const onSignal = (sig) => {
    abortedSignal = sig;
    failureCode = sig === 'SIGINT' ? 130 : 143;
    for (const { child } of activeChildren) terminateChildGroup(child, sig);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const isReady = (task) => {
    const def = taskCommandFn(task);
    for (const prereq of def.prereq || []) {
      if (pending.has(prereq) || active.has(prereq)) return false;
      if (!completed.has(prereq)) return false;
    }
    const group = WRITE_GROUPS[task];
    if (group && activeWriteGroups.has(group)) return false;
    return true;
  };

  try {
    while ((pending.size > 0 || active.size > 0) && failureCode === 0) {
      for (const task of [...pending]) {
        if (active.size >= jobs) break;
        if (!isReady(task)) continue;
        pending.delete(task);
        const execDef = resolveTaskExecution(task, plan, taskCommandFn, options);
        if (!execDef || !Array.isArray(execDef.cmd) || execDef.cmd.length === 0) {
          console.error(`Failed to resolve execution command for task: ${task}`);
          failureCode = 1;
          break;
        }
        const group = WRITE_GROUPS[task];
        if (group) activeWriteGroups.add(group);
        console.log(`RUN ${task}: ${execDef.cmd.join(' ')}`);
        const promise = runCommandAsync(
          execDef.cmd,
          path.resolve(options.root, execDef.cwd || '.'),
          process.env,
          activeChildren
        ).then((res) => ({ task, group, res }));
        active.set(task, promise);
      }

      if (failureCode !== 0) break;
      if (active.size === 0) {
        if (pending.size > 0) {
          console.error(`Scheduler deadlock: ${pending.size} pending task(s) cannot execute (${[...pending].join(', ')})`);
          failureCode = 1;
        }
        break;
      }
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

    if (failureCode !== 0 || abortedSignal) {
      await stopActiveChildren(activeChildren);
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  return failureCode;
}
