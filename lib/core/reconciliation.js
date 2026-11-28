/**
 * Cross-Corpus Memory Reconciliation for RSIAgent in DSH.
 * Detects conflicts, scope loss, and outdated assumptions to maintain an internally consistent memory bank.
 */

import path from 'node:path';
import { extractRecheckCommand, synthesizeRegressionProbe } from './distillation.js';

/** Tokenize text into an array of terms (words >= minLength plus CJK bigrams & unigrams). */
export function tokenizeTerms(text, { minLength = 2, includeUnigrams = true } = {}) {
  const lower = String(text || '').toLowerCase();
  const list = [];
  const words = lower
    .replace(/[^a-z0-9_\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= minLength);
  for (const w of words) list.push(w);

  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      list.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        list.push(run.slice(i, i + 2));
      }
      if (includeUnigrams) {
        for (let i = 0; i < run.length; i++) {
          list.push(run[i]);
        }
      }
    }
  }
  return list;
}

const SIGNIFICANT_SHORT_WORDS = new Set(['not', 'no', 'non', 'nor', 'off', 'bad', 'win', 'mac', 'arm']);

const NEGATION_WORDS = new Set([
  'not', 'no', 'never', 'neither', 'nor', 'none', 'without', 'avoid',
  'prevent', 'prohibit', 'forbidden', 'dont', 'cannot', 'cant',
  'shouldnt', 'wont', 'unsupported', 'disable', 'disabled'
]);

const NEGATION_CJK = ['不要', '不能', '不可', '严禁', '禁止', '切勿', '避免', '禁用', '不得', '勿', '不', '无', '非', '未'];

/** Extract negation / prohibitive tokens from text to evaluate semantic polarity. */
export function extractNegationTokens(text) {
  const lower = String(text || '').toLowerCase().replace(/['’]/g, '');
  const negTokens = new Set();

  const words = lower.replace(/[^a-z0-9_\s]/g, ' ').split(/\s+/);
  for (const w of words) {
    if (NEGATION_WORDS.has(w)) {
      negTokens.add(w);
    }
  }

  for (const cjk of NEGATION_CJK) {
    if (lower.includes(cjk)) {
      negTokens.add(cjk);
    }
  }

  return negTokens;
}

/** Check if two rules have a polarity conflict (e.g. affirmative vs prohibitive). */
export function hasPolarityConflict(ruleA, ruleB) {
  const negsA = extractNegationTokens(ruleA);
  const negsB = extractNegationTokens(ruleB);
  const hasNegA = negsA.size > 0;
  const hasNegB = negsB.size > 0;
  if (hasNegA !== hasNegB) return true;
  if (hasNegA && hasNegB) {
    let overlap = 0;
    for (const t of negsA) {
      if (negsB.has(t)) overlap++;
    }
    if (overlap === 0) return true;
  }
  return false;
}

/** Tokenize text into ASCII words (>3 chars or significant short terms) plus CJK character bigrams. */
export function tokenize(text) {
  const lower = String(text || '').toLowerCase();
  const tokens = new Set(
    lower
      .replace(/[^a-z0-9_\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 3 || SIGNIFICANT_SHORT_WORDS.has(w))
  );
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

/** Jaccard similarity of two token sets. */
export function jaccard(a, b) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.max(1, a.size + b.size - shared);
}

const GENERIC_TITLES = new Set([
  'untitled lesson',
  'unstructured experience note',
  'distilled environmental lesson',
  'lesson'
]);

function normalizeTitle(t) {
  return String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Extract rule / procedure text from an entry. */
export function extractRuleText(entry) {
  if (!entry) return '';
  if (entry.provenRule) return String(entry.provenRule).trim();
  if (entry.procedure) return String(entry.procedure).trim();
  if (entry.rule) return String(entry.rule).trim();

  const str = String(entry.content || '');
  const sections = str.split(/(?=^#{2,4}\s+)/m);
  for (const sec of sections) {
    const headerMatch = sec.match(/^#{2,4}\s+([^\r\n]+)/);
    if (!headerMatch) continue;
    const header = headerMatch[1].toLowerCase();
    const body = sec.replace(/^#{2,4}\s+[^\r\n]+[\r\n]*/, '').trim();
    if (/proven\s*rule|recommended|action|规则|建议|最佳实践|procedure/i.test(header)) {
      return body;
    }
  }

  return str.trim();
}

/** Extract atomic condition key-value pairs from text. */
export function extractAtomicConditions(text) {
  const str = String(text || '').trim();
  if (!str) return { when: {}, note: '' };

  const when = {};
  const lower = str.toLowerCase();

  // OS / Platform
  const osMatch = lower.match(/\b(?:os|platform)\s*[:=]\s*([a-zA-Z0-9_.-]+)\b/);
  if (osMatch) {
    let osVal = osMatch[1];
    if (/(?:darwin|macos|osx|mac)/.test(osVal)) osVal = 'darwin';
    else if (/(?:linux|ubuntu|debian|alpine|centos)/.test(osVal)) osVal = 'linux';
    else if (/(?:win32|windows)/.test(osVal)) osVal = 'win32';
    when.os = osVal;
  } else {
    if (/\b(?:macos|darwin|osx)\b/.test(lower)) when.os = 'darwin';
    else if (/\b(?:linux|ubuntu|debian|alpine)\b/.test(lower)) when.os = 'linux';
    else if (/\b(?:windows|win32)\b/.test(lower)) when.os = 'win32';
  }

  // Node runtime version
  const nodeMatch = lower.match(/\b(?:node|node_version)\s*[:=]?\s*(?:v|version\s*)?([0-9]+)\b/);
  if (nodeMatch) {
    when.node = nodeMatch[1];
  } else {
    const nodeVerMatch = lower.match(/\bnode\s*(?:v?18|18\.\d+)\b/);
    if (nodeVerMatch) when.node = '18';
    const node20Match = lower.match(/\bnode\s*(?:v?20|20\.\d+)\b/);
    if (node20Match) when.node = '20';
    const node22Match = lower.match(/\bnode\s*(?:v?22|22\.\d+)\b/);
    if (node22Match) when.node = '22';
  }

  // Arch
  const archMatch = lower.match(/\b(?:arch)\s*[:=]\s*([a-zA-Z0-9_.-]+)\b/);
  if (archMatch) {
    when.arch = archMatch[1];
  } else if (/\b(?:arm64|aarch64)\b/.test(lower)) {
    when.arch = 'arm64';
  } else if (/\b(?:x64|x86_64)\b/.test(lower)) {
    when.arch = 'x64';
  }

  // Additional key: value pairs
  const kvMatches = lower.matchAll(/\b([a-z0-9_-]+)\s*[:=]\s*([a-z0-9_.-]+)\b/g);
  for (const m of kvMatches) {
    const k = m[1];
    const v = m[2];
    if (!when[k] && !['http', 'https', 'preconditions', 'ref', 'rule_ref', 'note'].includes(k)) {
      when[k] = v;
    }
  }

  return { when, note: str };
}

/** Parse branch preconditions from an entry. */
export function parseBranchPreconditions(entry) {
  if (!entry) return [];
  if (Array.isArray(entry.preconditions)) {
    return entry.preconditions.map(item => ({
      when: (item && typeof item === 'object' && item.when) ? item.when : {},
      rule_ref: (item && typeof item === 'object' && item.rule_ref) ? String(item.rule_ref) : String(entry.id || ''),
      note: (item && typeof item === 'object' && item.note) ? String(item.note) : ''
    }));
  }

  let text = '';
  if (typeof entry.preconditions === 'string' && entry.preconditions.trim()) {
    text = entry.preconditions.trim();
  } else if (entry.content) {
    const match = String(entry.content).match(/###\s+(?:Preconditions\s*(?:&|and)?\s*Context|Preconditions|前置条件|环境)\s*\r?\n+([\s\S]*?)(?=\r?\n###|$)/i);
    if (match) text = match[1].trim();
  }

  if (!text) {
    return [{ when: {}, rule_ref: String(entry.id || ''), note: '' }];
  }

  // Check if text contains multiple list items
  const lines = text.split(/\r?\n/).filter(l => l.trim().startsWith('-'));
  if (lines.length > 1) {
    const branches = [];
    for (const line of lines) {
      const clean = line.replace(/^-\s*/, '').trim();
      const parsed = extractAtomicConditions(clean);
      const refMatch = clean.match(/\b(?:ref|rule_ref)\s*[:=]?\s*([a-zA-Z0-9_.-]+)\b/i);
      branches.push({
        when: parsed.when,
        rule_ref: refMatch ? refMatch[1] : String(entry.id || ''),
        note: parsed.note
      });
    }
    return branches;
  }

  const single = extractAtomicConditions(text);
  return [{
    when: single.when,
    rule_ref: String(entry.id || ''),
    note: single.note
  }];
}

function areConditionsEqual(w1, w2) {
  const k1 = Object.keys(w1 || {}).sort();
  const k2 = Object.keys(w2 || {}).sort();
  if (k1.length !== k2.length) return false;
  for (let i = 0; i < k1.length; i++) {
    if (k1[i] !== k2[i] || String(w1[k1[i]]) !== String(w2[k2[i]])) return false;
  }
  return true;
}

/** Check if two sets of branch preconditions can be merged. */
export function canMergeBranches(oldBranches, newBranches) {
  if (!Array.isArray(oldBranches) || oldBranches.length === 0) return false;
  if (!Array.isArray(newBranches) || newBranches.length === 0) return false;

  const oldHasKeys = oldBranches.every(b => Object.keys(b.when || {}).length > 0);
  const newHasKeys = newBranches.every(b => Object.keys(b.when || {}).length > 0);
  if (!oldHasKeys || !newHasKeys) return false;

  const oldKeys = new Set(oldBranches.flatMap(b => Object.keys(b.when || {})));
  const newKeys = new Set(newBranches.flatMap(b => Object.keys(b.when || {})));

  // Must share at least one discriminator key (e.g. both partition on 'os' or 'node')
  const sharedKeys = [...oldKeys].filter(k => newKeys.has(k));
  if (sharedKeys.length === 0) return false;

  for (const nb of newBranches) {
    for (const ob of oldBranches) {
      if (areConditionsEqual(nb.when, ob.when)) {
        return false;
      }
    }
  }

  return true;
}

/** Combine old and new branches into a unified branch list. */
export function mergeBranchPreconditions(oldBranches, newBranches, oldId, newId) {
  const merged = [];
  for (const b of oldBranches) {
    merged.push({
      when: b.when,
      rule_ref: b.rule_ref || oldId,
      note: b.note || ''
    });
  }
  for (const b of newBranches) {
    merged.push({
      when: b.when,
      rule_ref: b.rule_ref || newId,
      note: b.note || ''
    });
  }
  return merged;
}

/** Format branch preconditions as markdown list. */
export function renderBranchPreconditionsMarkdown(branches) {
  return branches.map(b => {
    const whenStr = Object.entries(b.when).map(([k, v]) => `${k}: ${v}`).join(', ');
    const noteStr = b.note ? `: ${b.note}` : '';
    return `- Branch [${whenStr}] (ref: ${b.rule_ref})${noteStr}`;
  }).join('\n');
}

export class MemoryReconciler {
  constructor(options = {}) {
    this.overlapThreshold = options.overlapThreshold ?? 0.35;
  }

  /**
   * Compare a new entry against all existing entries in the memory bank.
   * @returns {{conflicts: Array<object>, merges: Array<object>, safeToInsert: boolean}}
   */
  analyzeConsistency(existingEntries = [], newEntry) {
    if (!newEntry) {
      return { conflicts: [], merges: [], safeToInsert: false };
    }

    const conflicts = [];
    const merges = [];
    const newTokens = tokenize(`${newEntry.title || ''} ${newEntry.content || ''}`);

    for (const oldEntry of existingEntries) {
      if (oldEntry.id === newEntry.id) {
        merges.push({
          type: 'exact_id_overwrite',
          oldId: oldEntry.id,
          reason: `Entry with ID '${oldEntry.id}' already exists. New entry will update and supersede it.`
        });
        continue;
      }
      // Entries already superseded do not need to be re-annotated.
      if (Array.isArray(oldEntry.tags) && oldEntry.tags.includes('superseded')) continue;

      const overlap = jaccard(newTokens, tokenize(`${oldEntry.title || ''} ${oldEntry.content || ''}`));

      // 1. Same lesson topic evolution or explicit supersession
      // Requires: non-generic full or high-similarity title, matching category, and material content overlap
      const normOld = normalizeTitle(oldEntry.title);
      const normNew = normalizeTitle(newEntry.title);
      const isGeneric = GENERIC_TITLES.has(normOld) || GENERIC_TITLES.has(normNew);
      const titleSim = normOld === normNew ? 1.0 : jaccard(tokenize(normOld), tokenize(normNew));
      const sameTopic = !isGeneric
        && normOld.length > 0
        && (normOld === normNew || titleSim >= 0.7)
        && (oldEntry.category || 'workflow') === (newEntry.category || 'workflow')
        && overlap > this.overlapThreshold;
      const explicitSupersede = Array.isArray(newEntry.supersedes) && newEntry.supersedes.includes(oldEntry.id);
      if (explicitSupersede || sameTopic) {
        // v0.5.0: Check for 3-Way Causal Branch Merge
        if (sameTopic && !explicitSupersede) {
          const ruleOld = extractRuleText(oldEntry);
          const ruleNew = extractRuleText(newEntry);
          const tokensOldRule = tokenize(ruleOld);
          const tokensNewRule = tokenize(ruleNew);
          const ruleSimilarity = jaccard(tokensOldRule, tokensNewRule);
          const polarityConflict = hasPolarityConflict(ruleOld, ruleNew);

          if (ruleSimilarity >= 0.8 && !polarityConflict) {
            const oldBranches = parseBranchPreconditions(oldEntry);
            const newBranches = parseBranchPreconditions(newEntry);

            if (canMergeBranches(oldBranches, newBranches)) {
              const mergedBranches = mergeBranchPreconditions(oldBranches, newBranches, oldEntry.id, newEntry.id);
              const oldTs = new Date(oldEntry.last_validated_at || oldEntry.created_at || Date.now()).getTime();
              const newTs = new Date(newEntry.last_validated_at || newEntry.created_at || Date.now()).getTime();
              const mergedLastValidatedAt = new Date(Math.min(isNaN(oldTs) ? Date.now() : oldTs, isNaN(newTs) ? Date.now() : newTs)).toISOString();

              merges.push({
                type: '3way_branch_merge',
                oldId: oldEntry.id,
                oldTitle: oldEntry.title,
                newId: newEntry.id,
                newTitle: newEntry.title,
                ruleSimilarity: Math.round(ruleSimilarity * 100),
                mergedPreconditions: mergedBranches,
                mergedLastValidatedAt,
                reason: `3-Way Causal Branch Merge: compatible environmental preconditions detected with ${Math.round(ruleSimilarity * 100)}% rule similarity.`
              });
              continue;
            }
          }
        }

        const ruleOld = extractRuleText(oldEntry);
        const ruleNew = extractRuleText(newEntry);
        const polarityConflict = hasPolarityConflict(ruleOld, ruleNew);

        conflicts.push({
          oldId: oldEntry.id,
          oldTitle: oldEntry.title,
          newId: newEntry.id,
          newTitle: newEntry.title,
          overlap: Math.round(overlap * 100),
          reason: explicitSupersede
            ? `Explicitly superseded by ${newEntry.id}.`
            : (polarityConflict
              ? `Polarity conflict detected in rule recommendation ('${ruleOld}' vs '${ruleNew}').`
              : `Same lesson topic ('${newEntry.title}') with evolved procedure/specification.`)
        });
        continue;
      }

      // 2. High lexical overlap with semantic contradiction
      if (overlap > this.overlapThreshold) {
        const signals = this.detectSemanticContradiction(oldEntry.content || '', newEntry.content || '');
        if (signals.hasContradiction) {
          conflicts.push({
            oldId: oldEntry.id,
            oldTitle: oldEntry.title,
            newId: newEntry.id,
            newTitle: newEntry.title,
            overlap: Math.round(overlap * 100),
            reason: signals.reason
          });
        } else {
          merges.push({
            type: 'related_topic',
            oldId: oldEntry.id,
            newId: newEntry.id,
            overlap: Math.round(overlap * 100)
          });
        }
      }
    }

    return { conflicts, merges, safeToInsert: conflicts.length === 0 };
  }

  /** Simple rule-based detector for common command/procedural contradictions. */
  detectSemanticContradiction(oldText, newText) {
    const o = String(oldText).toLowerCase();
    const n = String(newText).toLowerCase();

    const negationPatterns = [
      { positive: /\balways\s+use\b/, negative: /\b(?:do not|don't|never|avoid)\s+use\b/ },
      { positive: /\brequired\b/, negative: /\b(?:optional|deprecated|prohibited)\b/ },
      { positive: /\bsuccessfully\b/, negative: /\b(?:fails|causes crash|segfault)\b/ },
      { positive: /(?:总是|必须|务必)(?:使用|用)/, negative: /(?:不要|禁止|避免|切勿)(?:使用|用)/ }
    ];

    for (const pat of negationPatterns) {
      if ((pat.positive.test(o) && pat.negative.test(n)) || (pat.negative.test(o) && pat.positive.test(n))) {
        return {
          hasContradiction: true,
          reason: 'Direct procedural contradiction detected (e.g., affirmative vs prohibition rule).'
        };
      }
    }
    return { hasContradiction: false, reason: '' };
  }

  /**
   * Execute reconciliation on the memory bank:
   * annotates superseded old entries (in their own scope) and writes the new entry.
   * Runs under the bank lock so concurrent commits cannot interleave their
   * read-modify-write cycles. Only trusted entries are considered: unsigned
   * workspace files can neither be superseded (which would re-sign them) nor
   * influence the new entry.
   */
  async reconcileAndCommit(memoryBank, newEntry, scope = 'workspace') {
    const run = async () => {
      const existing = await memoryBank.listAll({ trustedOnly: true });
      const analysis = this.analyzeConsistency(existing, newEntry);

      // Handle 3-Way Causal Branch Merges
      const branchMerges = analysis.merges.filter(m => m.type === '3way_branch_merge');
      for (const bm of branchMerges) {
        const old = await memoryBank.get(bm.oldId, { trustedOnly: true });
        if (old) {
          old.status = 'SUPERSEDED';
          old.superseded_by = newEntry.id;
          old.team_signature = null;
          old.team_signer = null;
          old.tags = Array.from(new Set([...(old.tags || []), 'deprecated', 'superseded']));
          old.content = `> ⚠️ **SUPERSEDED / BRANCH MERGE NOTICE**: This earlier rule was merged into branch rule \`${newEntry.id}\` on ${new Date().toISOString()}.\n> Reason: ${bm.reason}\n\n` + old.content;
          await memoryBank.save(old, old.scope || scope);
        }

        newEntry.preconditions = bm.mergedPreconditions;
        newEntry.supersedes = Array.from(new Set([...(newEntry.supersedes || []), bm.oldId]));
        newEntry.last_validated_at = bm.mergedLastValidatedAt;

        const branchMd = renderBranchPreconditionsMarkdown(bm.mergedPreconditions);
        if (/###\s+(?:Preconditions\s*(?:&|and)?\s*Context|Preconditions|前置条件|环境)/i.test(newEntry.content)) {
          newEntry.content = newEntry.content.replace(/(###\s+(?:Preconditions\s*(?:&|and)?\s*Context|Preconditions|前置条件|环境)\s*\r?\n+)([\s\S]*?)(?=\r?\n###|$)/i, `$1${branchMd}\n\n`);
        } else {
          newEntry.content = `### Preconditions & Context\n${branchMd}\n\n` + newEntry.content;
        }
      }

      for (const conflict of analysis.conflicts) {
        const old = await memoryBank.get(conflict.oldId, { trustedOnly: true });
        if (!old) continue;
        old.status = 'SUPERSEDED';
        old.superseded_by = newEntry.id;
        old.team_signature = null;
        old.team_signer = null;
        old.tags = Array.from(new Set([...(old.tags || []), 'deprecated', 'superseded']));
        old.content = `> ⚠️ **SUPERSEDED / CONFLICT NOTICE**: This earlier rule was refuted or qualified by \`${newEntry.id}\` on ${new Date().toISOString()}.\n> Reason: ${conflict.reason}\n\n` + old.content;
        // Keep the annotated entry in the scope it was read from.
        await memoryBank.save(old, old.scope || scope);
      }

      const result = await memoryBank.save(newEntry, scope);
      const isVerified = newEntry.verified === true || (newEntry.verified !== false && newEntry.confidence === 'VERIFIED');
      const probeCmd = String(newEntry.verifyCommand || extractRecheckCommand(newEntry.content) || '').trim();
      const workdir = memoryBank.workspaceRoot || (memoryBank.workspaceDir ? path.resolve(memoryBank.workspaceDir, '..', '..') : null);
      let synthesizedProbe = null;
      if (isVerified && probeCmd && workdir) {
        synthesizedProbe = await synthesizeRegressionProbe(workdir, {
          memoryId: newEntry.id,
          title: newEntry.title,
          target: newEntry.target || '',
          probeCommand: probeCmd,
          expectedExitCode: typeof newEntry.expectedExitCode === 'number' ? newEntry.expectedExitCode : 0
        });
      }

      return {
        committed: result,
        ...(synthesizedProbe ? { synthesizedProbe } : {}),
        reconciliationReport: {
          conflictsResolved: analysis.conflicts.length,
          branchMergesResolved: branchMerges.length,
          relatedTopicsFound: analysis.merges.length,
          conflicts: analysis.conflicts,
          merges: analysis.merges,
          branchMerges
        }
      };
    };
    return typeof memoryBank.withLock === 'function' ? memoryBank.withLock(run, scope) : run();
  }
}
