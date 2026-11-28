import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { MemoryBank } from '../lib/core/memory.js';
import { MemoryReconciler } from '../lib/core/reconciliation.js';

test('MemoryReconciler contradiction detection and resolution', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-recon-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  // Seed older entry with broad affirmative rule
  await bank.save({
    id: 'git-pull-rule',
    title: 'Git synchronization standard',
    category: 'workflow',
    tags: ['git'],
    content: 'Always use git pull with force merge on production branches.'
  }, 'workspace');

  // New conflicting entry
  const newEntry = {
    id: 'git-pull-safe-rebase',
    title: 'Git synchronization safe practice',
    category: 'workflow',
    tags: ['git'],
    content: 'Never use force merge on production branches; always use rebase or fast-forward.'
  };

  const commitResult = await reconciler.reconcileAndCommit(bank, newEntry, 'workspace');

  assert.ok(commitResult.committed);
  assert.equal(commitResult.reconciliationReport.conflictsResolved, 1);

  // Check that old entry was annotated with SUPERSEDED notice
  const updatedOld = await bank.get('git-pull-rule');
  assert.match(updatedOld.content, /SUPERSEDED \/ CONFLICT NOTICE/);
  assert.ok(updatedOld.tags.includes('deprecated'));
});

test('MemoryReconciler supersedes old entry when same lesson topic procedure evolves', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-recon-topic-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  // Old rule with legacy build procedure (no negation keywords)
  await bank.save({
    id: 'exploration-build-legacy',
    title: 'run npm run build',
    category: 'workflow',
    tags: ['build'],
    content: 'run npm run build --legacy-peer-deps on release builds'
  }, 'workspace');

  // Evolved rule with modern procedure (no negation keywords)
  const evolvedEntry = {
    id: 'exploration-build-modern',
    title: 'run npm run build',
    category: 'workflow',
    tags: ['build'],
    content: 'run npm run build --modern-deps on release builds'
  };

  const commitResult = await reconciler.reconcileAndCommit(bank, evolvedEntry, 'workspace');

  assert.ok(commitResult.committed);
  assert.equal(commitResult.reconciliationReport.conflictsResolved, 1);
  assert.ok(commitResult.reconciliationReport.conflicts[0].reason.includes('Same lesson topic'));

  // Old rule must be annotated as superseded despite absence of negation words
  const oldEntry = await bank.get('exploration-build-legacy');
  assert.match(oldEntry.content, /SUPERSEDED \/ CONFLICT NOTICE/);
  assert.ok(oldEntry.tags.includes('deprecated'));
  assert.ok(oldEntry.tags.includes('superseded'));

  // New rule is active without deprecated tag
  const newEntry = await bank.get('exploration-build-modern');
  assert.ok(!newEntry.tags.includes('deprecated'));
});

test('MemoryReconciler avoids false-positive supersession on generic titles, low overlap, or truncated long titles', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-recon-guards-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  // 1. Generic title with zero overlap
  const gen1 = { id: 'gen-1', title: 'Untitled lesson', category: 'workflow', content: 'alpha beta gamma delta epsilon' };
  const gen2 = { id: 'gen-2', title: 'Untitled lesson', category: 'workflow', content: 'zeta eta theta iota kappa lambda' };
  await bank.save(gen1, 'workspace');
  const resGen = await reconciler.reconcileAndCommit(bank, gen2, 'workspace');
  assert.equal(resGen.reconciliationReport.conflictsResolved, 0, 'Generic titles must not trigger auto-supersession');
  const checkGen1 = await bank.get('gen-1');
  assert.ok(!checkGen1.tags.includes('deprecated'), 'Generic title rule 1 must remain active');

  // 2. Long titles differing only after 80 chars
  const long1 = { id: 'long-1', title: 'A'.repeat(100) + '1', category: 'workflow', content: 'common test content for long title 1' };
  const long2 = { id: 'long-2', title: 'A'.repeat(100) + '2', category: 'workflow', content: 'common test content for long title 2' };
  await bank.save(long1, 'workspace');
  const resLong = await reconciler.reconcileAndCommit(bank, long2, 'workspace');
  assert.equal(resLong.reconciliationReport.conflictsResolved, 0, 'Long titles differing after 80 chars must not be treated as same topic');
  const checkLong1 = await bank.get('long-1');
  assert.ok(!checkLong1.tags.includes('deprecated'), 'Long title rule 1 must remain active');

  // 3. Same title but completely low overlap (unrelated tasks)
  const low1 = { id: 'low-1', title: 'Build script', category: 'workflow', content: 'compile rust backend binary with cargo build --release' };
  const low2 = { id: 'low-2', title: 'Build script', category: 'workflow', content: 'package electron desktop app with vite and electron-builder' };
  await bank.save(low1, 'workspace');
  const resLow = await reconciler.reconcileAndCommit(bank, low2, 'workspace');
  assert.equal(resLow.reconciliationReport.conflictsResolved, 0, 'Same title with low overlap must not trigger auto-supersession');
  const checkLow1 = await bank.get('low-1');
  assert.ok(!checkLow1.tags.includes('deprecated'), 'Unrelated build script rule 1 must remain active');
});

test('v0.5.0 3-Way Causal Reconciliation: Example 1 - macOS vs Linux spawn PATH resolution', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-3way-os-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  // 1. Seed macOS rule created earlier (e.g. 5 days ago)
  const fiveDaysAgo = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  await bank.save({
    id: 'mem_a1b2',
    title: 'child_process.spawn executable path resolution',
    category: 'workflow',
    tags: ['spawn', 'child_process'],
    confidence: 'VERIFIED',
    status: 'ACTIVE',
    last_validated_at: fiveDaysAgo,
    created_at: fiveDaysAgo,
    preconditions: 'os: darwin / macOS platform with non-standard launchd PATH',
    content: [
      '### Preconditions & Context',
      'os: darwin / macOS platform with non-standard launchd PATH',
      '',
      '### Proven Rule / Recommended Action',
      'Always specify absolute executable path or pass explicit env PATH when invoking child_process.spawn with shell false.',
      '',
      '### Pitfall / Failure Mechanism',
      'spawn ENOENT error on Darwin due to GUI / launchd PATH truncation.',
      '',
      '### Evidence',
      'Verified with node --test on macOS 14.5'
    ].join('\n')
  }, 'workspace');

  // 2. Incoming Linux rule from another developer / environment
  const today = new Date().toISOString();
  const incomingLinux = {
    id: 'mem_c3d4',
    title: 'child_process.spawn executable path resolution',
    category: 'workflow',
    tags: ['spawn', 'child_process'],
    confidence: 'VERIFIED',
    status: 'ACTIVE',
    last_validated_at: today,
    created_at: today,
    preconditions: 'os: linux / Linux server environment with POSIX PATH',
    content: [
      '### Preconditions & Context',
      'os: linux / Linux server environment with POSIX PATH',
      '',
      '### Proven Rule / Recommended Action',
      'Always specify absolute executable path or pass explicit env PATH when invoking child_process.spawn with shell false.',
      '',
      '### Pitfall / Failure Mechanism',
      'spawn ENOENT error on Linux when running in isolated container without /usr/local/bin.',
      '',
      '### Evidence',
      'Verified with node --test on Ubuntu 22.04'
    ].join('\n')
  };

  const result = await reconciler.reconcileAndCommit(bank, incomingLinux, 'workspace');
  assert.ok(result.committed);
  assert.equal(result.reconciliationReport.branchMergesResolved, 1, 'Should resolve 1 branch merge');
  assert.equal(result.reconciliationReport.conflictsResolved, 0, 'No destructive conflicts');

  // Verify old macOS entry status
  const oldEntry = await bank.get('mem_a1b2');
  assert.equal(oldEntry.status, 'SUPERSEDED');
  assert.equal(oldEntry.superseded_by, 'mem_c3d4');
  assert.ok(oldEntry.tags.includes('superseded'));
  assert.match(oldEntry.content, /SUPERSEDED \/ BRANCH MERGE NOTICE/);

  // Verify merged incoming rule
  const mergedEntry = await bank.get('mem_c3d4');
  assert.equal(mergedEntry.status, 'ACTIVE');
  assert.ok(mergedEntry.supersedes.includes('mem_a1b2'));
  // Oldest last_validated_at preserved
  assert.equal(mergedEntry.last_validated_at, fiveDaysAgo, 'Conservative inheritance of oldest validation date');

  // Verify structured preconditions schema
  assert.ok(Array.isArray(mergedEntry.preconditions));
  assert.equal(mergedEntry.preconditions.length, 2);
  const darwinBranch = mergedEntry.preconditions.find(b => b.when?.os === 'darwin');
  const linuxBranch = mergedEntry.preconditions.find(b => b.when?.os === 'linux');
  assert.ok(darwinBranch, 'Must contain darwin branch');
  assert.equal(darwinBranch.rule_ref, 'mem_a1b2');
  assert.ok(linuxBranch, 'Must contain linux branch');
  assert.equal(linuxBranch.rule_ref, 'mem_c3d4');

  // Verify rendered markdown in content
  assert.match(mergedEntry.content, /Branch \[os: darwin\] \(ref: mem_a1b2\)/);
  assert.match(mergedEntry.content, /Branch \[os: linux\] \(ref: mem_c3d4\)/);
});

test('v0.5.0 3-Way Causal Reconciliation: Example 2 - Node 18 vs Node 20 ESM API resolution', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-3way-node-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  const tenDaysAgo = new Date(Date.now() - 10 * 86400 * 1000).toISOString();
  await bank.save({
    id: 'mem_node18',
    title: 'ESM module current directory path resolution',
    category: 'workflow',
    tags: ['esm', 'node'],
    confidence: 'VERIFIED',
    status: 'ACTIVE',
    last_validated_at: tenDaysAgo,
    created_at: tenDaysAgo,
    preconditions: 'node: 18 / Node.js 18 runtime environment',
    content: [
      '### Preconditions & Context',
      'node: 18 / Node.js 18 runtime environment',
      '',
      '### Proven Rule / Recommended Action',
      'Use fileURLToPath(import.meta.url) and path.dirname to obtain current directory path in native ESM modules.',
      '',
      '### Pitfall / Failure Mechanism',
      'import.meta.dirname is undefined in Node 18 causing ReferenceError.',
      '',
      '### Evidence',
      'Verified with node v18.20.0'
    ].join('\n')
  }, 'workspace');

  const today = new Date().toISOString();
  const incomingNode20 = {
    id: 'mem_node20',
    title: 'ESM module current directory path resolution',
    category: 'workflow',
    tags: ['esm', 'node'],
    confidence: 'VERIFIED',
    status: 'ACTIVE',
    last_validated_at: today,
    created_at: today,
    preconditions: 'node: 20 / Node.js 20 runtime environment',
    content: [
      '### Preconditions & Context',
      'node: 20 / Node.js 20 runtime environment',
      '',
      '### Proven Rule / Recommended Action',
      'Use fileURLToPath(import.meta.url) and path.dirname or native import.meta.dirname to obtain current directory path in native ESM modules.',
      '',
      '### Pitfall / Failure Mechanism',
      'Relying on CommonJS __dirname in native ESM triggers ReferenceError.',
      '',
      '### Evidence',
      'Verified with node v20.18.0'
    ].join('\n')
  };

  const result = await reconciler.reconcileAndCommit(bank, incomingNode20, 'workspace');
  assert.ok(result.committed);
  assert.equal(result.reconciliationReport.branchMergesResolved, 1);

  const oldEntry = await bank.get('mem_node18');
  assert.equal(oldEntry.status, 'SUPERSEDED');
  assert.equal(oldEntry.superseded_by, 'mem_node20');

  const mergedEntry = await bank.get('mem_node20');
  assert.equal(mergedEntry.status, 'ACTIVE');
  assert.equal(mergedEntry.last_validated_at, tenDaysAgo);
  assert.equal(mergedEntry.preconditions.length, 2);

  const branch18 = mergedEntry.preconditions.find(b => b.when?.node === '18');
  const branch20 = mergedEntry.preconditions.find(b => b.when?.node === '20');
  assert.ok(branch18);
  assert.equal(branch18.rule_ref, 'mem_node18');
  assert.ok(branch20);
  assert.equal(branch20.rule_ref, 'mem_node20');
});

test('v0.5.0 3-Way Causal Reconciliation: Fallback to SUPERSEDED on low similarity or conflicting conditions', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rsi-3way-fallback-'));
  const bank = new MemoryBank({ workspaceDir: tempDir, globalDir: path.join(tempDir, 'global') });
  const reconciler = new MemoryReconciler();

  t.after(async () => {
    try { await fs.rm(tempDir, { recursive: true, force: true }); } catch {}
  });

  await bank.init();

  // 1. Low similarity test (< 0.8 rule similarity) despite different preconditions
  await bank.save({
    id: 'db-pool-old',
    title: 'Database connection pool configuration',
    category: 'workflow',
    preconditions: 'os: darwin',
    content: [
      '### Preconditions & Context',
      'os: darwin',
      '',
      '### Proven Rule / Recommended Action',
      'Always configure database connection pool with minimum 5 idle connections and 30s connection timeout.',
      '',
      '### Pitfall / Failure Mechanism',
      'Exhausted socket handles on macOS'
    ].join('\n')
  }, 'workspace');

  const incomingLowSim = {
    id: 'db-pool-new',
    title: 'Database connection pool configuration',
    category: 'workflow',
    preconditions: 'os: linux',
    content: [
      '### Preconditions & Context',
      'os: linux',
      '',
      '### Proven Rule / Recommended Action',
      'Never use database connection pool with idle connections; use ephemeral serverless proxies instead.',
      '',
      '### Pitfall / Failure Mechanism',
      'Cold start timeouts in container environments'
    ].join('\n')
  };

  const resLow = await reconciler.reconcileAndCommit(bank, incomingLowSim, 'workspace');
  assert.equal(resLow.reconciliationReport.branchMergesResolved, 0, 'Low rule similarity must NOT branch merge');
  assert.equal(resLow.reconciliationReport.conflictsResolved, 1, 'Falls back to standard supersede conflict');

  // 2. Identical conditions test (both claim os: darwin)
  await bank.save({
    id: 'darwin-tool-v1',
    title: 'Darwin build tool selection',
    category: 'workflow',
    preconditions: 'os: darwin',
    content: [
      '### Preconditions & Context',
      'os: darwin',
      '',
      '### Proven Rule / Recommended Action',
      'Always invoke clang++ with libc++ standard library flags.',
      '',
      '### Pitfall / Failure Mechanism',
      'Linker errors on macOS'
    ].join('\n')
  }, 'workspace');

  const incomingSameCondition = {
    id: 'darwin-tool-v2',
    title: 'Darwin build tool selection',
    category: 'workflow',
    preconditions: 'os: darwin',
    content: [
      '### Preconditions & Context',
      'os: darwin',
      '',
      '### Proven Rule / Recommended Action',
      'Always invoke clang++ with libc++ standard library flags and c++20.',
      '',
      '### Pitfall / Failure Mechanism',
      'Linker errors on macOS'
    ].join('\n')
  };

  const resSame = await reconciler.reconcileAndCommit(bank, incomingSameCondition, 'workspace');
  assert.equal(resSame.reconciliationReport.branchMergesResolved, 0, 'Identical conditions must NOT branch merge');
  assert.equal(resSame.reconciliationReport.conflictsResolved, 1, 'Falls back to standard supersede');

  // 3. Polarity conflict test: "Do use X" vs "Do not use X" (high lexical overlap but opposite polarity)
  await bank.save({
    id: 'spawn-opt-v1',
    title: 'Process spawn configuration guideline',
    category: 'workflow',
    preconditions: 'os: darwin',
    content: [
      '### Preconditions & Context',
      'os: darwin',
      '',
      '### Proven Rule / Recommended Action',
      'Do use spawn with shell option enabled for path expansion.',
      '',
      '### Evidence',
      'ok'
    ].join('\n')
  }, 'workspace');

  const incomingPolarityConflict = {
    id: 'spawn-opt-v2',
    title: 'Process spawn configuration guideline',
    category: 'workflow',
    preconditions: 'os: linux',
    content: [
      '### Preconditions & Context',
      'os: linux',
      '',
      '### Proven Rule / Recommended Action',
      'Do not use spawn with shell option enabled for path expansion.',
      '',
      '### Evidence',
      'ok'
    ].join('\n')
  };

  const resPolarity = await reconciler.reconcileAndCommit(bank, incomingPolarityConflict, 'workspace');
  assert.equal(resPolarity.reconciliationReport.branchMergesResolved, 0, 'Polarity conflict must NOT branch merge despite high similarity');
  assert.equal(resPolarity.reconciliationReport.conflictsResolved, 1, 'Must treat contradictory polarity as a supersede conflict');
  assert.match(resPolarity.reconciliationReport.conflicts[0].reason, /Polarity conflict/);
});
