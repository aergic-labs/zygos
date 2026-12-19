// Compute the next release version from conventional commits since the last v* tag.
// Updates package.json and package-lock.json when a bump is needed; emits GITHUB_OUTPUT.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const dryRun = process.argv.includes('--dry-run');

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function bumpVersion(version, bump) {
  const parts = version.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`invalid package version: ${version}`);
  }
  let [major, minor, patch] = parts;
  if (bump === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bump === 'minor') {
    minor += 1;
    patch = 0;
  } else if (bump === 'patch') {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function analyzeCommits(messages) {
  let bump = 'none';
  const rank = { none: 0, patch: 1, minor: 2, major: 3 };
  for (const message of messages) {
    const lines = message.split(/\r?\n/);
    const subject = (lines.find((line) => line.trim()) ?? '').trim();
    const body = lines.slice(1).join('\n');
    const match = subject.match(/^([a-zA-Z]+)(?:\([^)]*\))?(!)?:\s*/);
    const breaking = Boolean(match?.[2]) || /(^|\n)BREAKING[ -]CHANGE:/.test(body);
    const type = match?.[1]?.toLowerCase() ?? '';
    let candidate = 'none';
    if (breaking) candidate = 'major';
    else if (type === 'feat') candidate = 'minor';
    else if (type === 'fix' || type === 'perf') candidate = 'patch';
    if (rank[candidate] > rank[bump]) bump = candidate;
  }
  return bump;
}

let lastTag = '';
try {
  lastTag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*']);
} catch {
  lastTag = '';
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const currentVersion = pkg.version;

let nextVersion;
let bump;
let commit = false;

if (!lastTag) {
  nextVersion = currentVersion;
  bump = 'initial';
} else {
  const log = git(['log', `${lastTag}..HEAD`, '--format=%B%x1e']);
  const messages = log
    .split('\x1e')
    .map((m) => m.trim())
    .filter(Boolean);
  bump = analyzeCommits(messages);
  if (bump === 'none') {
    console.log(`release: no release-worthy commits since ${lastTag}; skipping`);
    writeOutputs({ skip: 'true', version: currentVersion, tag: '', commit: 'false' });
    process.exit(0);
  }
  const [maj] = currentVersion.split('.').map(Number);
  const effective = bump === 'major' && maj === 0 ? 'minor' : bump;
  nextVersion = bumpVersion(currentVersion, effective);
  commit = true;
}

const tag = `v${nextVersion}`;
if (git(['tag', '--list', tag])) {
  console.log(`release: tag ${tag} already exists; skipping`);
  writeOutputs({ skip: 'true', version: nextVersion, tag, commit: 'false' });
  process.exit(0);
}

if (commit && !dryRun) {
  pkg.version = nextVersion;
  writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  lock.version = nextVersion;
  if (lock.packages?.['']) lock.packages[''].version = nextVersion;
  writeFileSync('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

console.log(
  `release: ${lastTag || '(no prior tag)'} -> ${tag} (${bump}${dryRun ? ', dry run' : ''})`
);
writeOutputs({
  skip: 'false',
  version: nextVersion,
  tag,
  commit: commit ? 'true' : 'false',
});

function writeOutputs(values) {
  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`, 'utf8');
  }
}
