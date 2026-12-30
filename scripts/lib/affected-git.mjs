// Git diff/status helpers for the affected-task planner.
import { spawnSync } from 'node:child_process';

export function parseDiffNameStatusZ(output) {
  const tokens = output.split('\0').filter((token) => token.length > 0);
  const paths = [];
  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index++];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[index++];
      const newPath = tokens[index++];
      if (oldPath) paths.push(oldPath);
      if (newPath) paths.push(newPath);
    } else {
      const target = tokens[index++];
      if (target) paths.push(target);
    }
  }
  return [...new Set(paths)];
}

export function parseStatusZ(output) {
  const tokens = output.split('\0');
  const paths = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    const status = token.slice(0, 2);
    const target = token.slice(3);
    if (status.includes('R') || status.includes('C')) {
      paths.push(target);
      index += 1;
      if (tokens[index]) paths.push(tokens[index]);
    } else if (target) {
      paths.push(target);
    }
  }
  return [...new Set(paths)];
}

export function parseDiffNameStatus(output) {
  return parseDiffNameStatusZ(output);
}

function runGit(args, root) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'git command failed').trim());
  }
  return result.stdout;
}

export function validateCommitModeWorktree(root, headCommit) {
  const currentHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (currentHead.status !== 0) {
    return 'checked-out HEAD is unavailable for base/head comparison';
  }
  if (currentHead.stdout.trim() !== headCommit) {
    return `head commit ${headCommit} does not match checked-out HEAD ${currentHead.stdout.trim()}; graphs would describe a different tree`;
  }
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (status.status !== 0) return 'cannot inspect working tree status for base/head comparison';
  if (status.stdout.trim().length > 0) {
    return 'working tree has uncommitted changes; committed base/head graphs do not match the analyzed worktree';
  }
  return null;
}

export function changedPathsFromGit({ root, base, head, local }) {
  if (local) {
    const paths = new Set();
    const hasHead =
      spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, stdio: 'ignore' }).status === 0;
    if (hasHead) {
      const worktreeDiff = runGit(['diff', '--name-status', '-z', '-M', 'HEAD'], root);
      const cachedDiff = runGit(['diff', '--name-status', '-z', '-M', '--cached'], root);
      for (const item of parseDiffNameStatusZ(worktreeDiff)) paths.add(item);
      for (const item of parseDiffNameStatusZ(cachedDiff)) paths.add(item);
    } else {
      const status = runGit(['status', '--porcelain=v1', '-z'], root);
      for (const item of parseStatusZ(status)) paths.add(item);
    }
    const untracked = runGit(['ls-files', '--others', '--exclude-standard', '-z'], root);
    for (const item of untracked.split('\0')) if (item.trim()) paths.add(item);
    return { paths: [...paths].sort(), conservativeReason: null };
  }
  const baseCommit = runGit(['rev-parse', '--verify', `${base}^{commit}`], root).trim();
  const headCommit = runGit(['rev-parse', '--verify', `${head}^{commit}`], root).trim();
  const worktreeIssue = validateCommitModeWorktree(root, headCommit);
  if (worktreeIssue) {
    return { paths: [], conservativeReason: worktreeIssue };
  }
  const mergeBaseResult = spawnSync('git', ['merge-base', baseCommit, headCommit], {
    cwd: root,
    encoding: 'utf8',
  });
  if (mergeBaseResult.status !== 0) {
    return { paths: [], conservativeReason: `no merge-base between ${base} and ${head}` };
  }
  const mergeBase = mergeBaseResult.stdout.trim();
  const diff = runGit(['diff', '--name-status', '-z', '-M', mergeBase, headCommit], root);
  return { paths: parseDiffNameStatusZ(diff).sort(), conservativeReason: null };
}

