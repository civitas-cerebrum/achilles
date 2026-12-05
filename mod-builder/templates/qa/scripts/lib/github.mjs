// Open PRs per repository through the gh CLI, matched to a ticket by branch: a branch is named after the lower-cased
// ticket key, alone or followed by a dash and a description (acm-1234, acm-1234-fix-menu).
import { execFileSync } from 'node:child_process';

export function openPrs(repo, run = execFileSync) {
  try {
    const out = run('gh', ['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '200', '--json', 'number,headRefName,headRefOid,isDraft,url,title'], { encoding: 'utf8' });
    return JSON.parse(out).map((pr) => ({ ...pr, repo }));
  } catch (err) {
    throw new Error(`gh pr list --repo ${repo} failed: ${(err.stderr || err.message || '').toString().trim()}`);
  }
}

export function prsFor(prs, key) {
  const k = key.toLowerCase();
  return prs.filter((pr) => pr.headRefName.toLowerCase() === k || pr.headRefName.toLowerCase().startsWith(`${k}-`));
}

export const branchKey = (branch) => branch?.match(/^([a-z][a-z0-9]+-\d+)(?:-|$)/i)?.[1].toUpperCase() ?? null;
