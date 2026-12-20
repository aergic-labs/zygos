// Compute the next release version from conventional commits since the last v* tag,
// stamp CHANGELOG.md's [Unreleased] section as the release notes, and emit GITHUB_OUTPUT.
// Only feat/fix/perf/BREAKING ship; everything else lands on main without a release.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dryRun = process.argv.includes('--dry-run');

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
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

// Stamp the changelog and return the release notes. Fails when the section or
// its footer links are not in the shape a release expects.
function stampChangelog(version, lastTag, write) {
  const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');
  const heads = [];
  lines.forEach((line, i) => {
    if (line.startsWith('## ')) heads.push(i);
  });
  const open = heads.filter((i) => lines[i].trim() === '## [Unreleased]');
  if (open.length === 0) {
    fail(
      "CHANGELOG.md has no '## [Unreleased]' section. Add one at the top with a line describing this change (see AGENTS.md).",
    );
  }
  if (open.length > 1) {
    fail(`CHANGELOG.md has ${open.length} '## [Unreleased]' sections; keep one.`);
  }
  const start = open[0];
  const end = heads.find((i) => i > start) ?? lines.length;
  const notes = lines.slice(start + 1, end).join('\n').trim();
  if (!notes) {
    fail(
      "'## [Unreleased]' in CHANGELOG.md is empty. Add a line under '### Added', '### Changed', or '### Fixed' (see AGENTS.md).",
    );
  }

  const link = lines.findIndex((line) => /^\[Unreleased\]:\s+\S+/.test(line));
  if (link === -1) {
    fail("CHANGELOG.md has no '[Unreleased]: <url>' footer link; the release step needs it to point at the new tag.");
  }
  const base = lines[link].match(/^\[Unreleased\]:\s+(https?:\/\/\S+?)\/(?:compare|releases)\//)?.[1];
  if (!base) {
    fail("CHANGELOG.md '[Unreleased]' footer link must be a compare or releases URL.");
  }

  if (write) {
    const date = new Date().toISOString().slice(0, 10);
    lines.splice(start, 1, `## [${version}] - ${date}`);
    const at = link;
    lines[at] = `[Unreleased]: ${base}/compare/v${version}...HEAD`;
    lines.splice(
      at + 1,
      0,
      lastTag
        ? `[${version}]: ${base}/compare/${lastTag}...v${version}`
        : `[${version}]: ${base}/releases/tag/v${version}`,
    );
    writeFileSync('CHANGELOG.md', lines.join('\n'), 'utf8');
  }
  return notes;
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
    writeOutputs({ skip: 'true', version: currentVersion, tag: '', commit: 'false', notes_file: '' });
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
  writeOutputs({ skip: 'true', version: nextVersion, tag, commit: 'false', notes_file: '' });
  process.exit(0);
}

// Validate the changelog before writing anything; a missing entry fails the job.
const notes = stampChangelog(nextVersion, lastTag, !dryRun);

if (commit && !dryRun) {
  pkg.version = nextVersion;
  writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  lock.version = nextVersion;
  if (lock.packages?.['']) lock.packages[''].version = nextVersion;
  writeFileSync('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

const notesFile = join(process.env.RUNNER_TEMP || tmpdir(), 'release-notes.md');
if (!dryRun) writeFileSync(notesFile, `${notes}\n`, 'utf8');

console.log(
  `release: ${lastTag || '(no prior tag)'} -> ${tag} (${bump}${dryRun ? ', dry run' : ''})`
);
writeOutputs({
  skip: 'false',
  version: nextVersion,
  tag,
  commit: commit ? 'true' : 'false',
  notes_file: notesFile,
});

function writeOutputs(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`, 'utf8');
}
