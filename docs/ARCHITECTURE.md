# dsh-rsi Architecture and Verification Report (v0.5.0)

## 1. One-Core Dual-Dispatch Architecture

`dsh-rsi` implements the RSIAgent framework (arXiv:2609.15364) using a zero-external-dependency core (`lib/core/`) that powers two distribution surfaces:

1. **DSH Native Plugin Mode (`lib/index.js`)**:
   - Mounts onto the Cordis IoC runtime (`prompt`, `tool`, `agent`, `workflowEngine`).
   - Registers six native tools (`rsi_query_memory`, `rsi_verify`, `rsi_distill_memory`, `rsi_reconcile_memory`, `rsi_explore`, `rsi_practice`) and four prompt fragments (`epistemic-core`, `rsi-protocol`, `memory-preamble`, `verifier-blind`).
   - Spawns isolated sub-agents (`agent.createSession` with `history: []`) for zero-history double-blind verification.

2. **Standalone Single-Skill Mode (`skills/rsi/`)**:
   - Bundles `bin/rsi.mjs` and `lib/core/*` via `esbuild` into a single zero-dependency executable (`skills/rsi/scripts/rsi-cli.mjs` and `skills/rsi/scripts/rsi-cli.js`, ~120 KB unminified for source auditability, ~28 KB compressed inside `skills/rsi.zip`).
   - Allows any agent environment with `Bash` and `Node.js >= 20` (Claude Code, Cursor, Windsurf, OpenHands, Cline, Roo Code) to execute the full self-evolution closed loop (`context -> verify -> distill -> practice -> regression`) without an MCP server or plugin host.
   - **Workspace-Write Sandbox Resilience**: In restricted agent sandboxes where `~/.dsh/storages/rsi/memory` exists on disk (so `mkdir` succeeds) but creating files inside it returns `EPERM`/`EACCES`, `MemoryBank.withLock(fn, scope)` locks only the active target scope directory (`.rsi/memory` for `workspace` commits), and both `acquireFileLock` and `save` gracefully degrade to workspace-only mode while preserving read access to global memories.

---

## 2. Cordis Session Completion Hook Audit and Dual-End Gatekeeping

### 2.1 Audit Conclusion on Cordis Completion Lifecycle Hooks

During Milestone 3 (v0.4.0), we audited the Cordis lifecycle surface exposed to DSH plugins (`ctx.effect`, `ctx.on`, `ctx.prompt`, `ctx.tool`):

- **Finding**: Cordis provides event dispatch via `ctx.on(eventName, listener)` when the host runtime exposes lifecycle events such as `session:finish`, `agent:before-finish`, or `turn:end`. However, standard DSH presets do not guarantee a synchronous blocking `beforeSessionFinish` hook across all host adapters; in minimal presets (`standard` without full event bus hooks), `ctx.on` may either be absent or non-blocking.
- **Architectural Resolution (Dual-Defense Gatekeeping)**:
  1. **Event Hook Interception (`ctx.on('session:finish', ...)` in `lib/index.js`)**: When the host exposes `ctx.on`, `dsh-rsi` registers a `session:finish` listener backed by `SessionGatekeeper`. If the session has unverified state (`dirty: true` without a `PASS` `verification_receipt`), the listener returns `{ allowed: false, block: true, reason, reminder }` and attaches `event.gatekeeperWarning` to intercept premature completion.
  2. **Prompt-Fragment & Tool Output Fallback (`dsh-rsi:rsi-protocol` & `---RSI-GUIDANCE---`)**: For hosts where `session:finish` is non-blocking or unavailable, `SessionGatekeeper.evaluate()` dynamically injects an explicit `[GATEKEEPER WARNING]` into the `dsh-rsi:rsi-protocol` prompt fragment whenever `gatekeeper.dirty` is active, and CLI subcommands append a deterministic `---RSI-GUIDANCE-BEGIN--- / ---RSI-GUIDANCE-END---` state-machine block at the end of every command output.

### 2.2 Prompt Injection Guard on CLI Guidance Blocks

Because `.rsi/memory/*.md` and `.rsi/probes/*.json` are stored in the workspace and may originate from untrusted repositories (e.g., via `git clone`), rendering dynamic fields inside `---RSI-GUIDANCE-BEGIN---` / `---RSI-GUIDANCE-END---` could enable Indirect Prompt Injection.

`lib/core/verifier.js` enforces two strict invariants:
1. **Marker Stripping (`sanitizeGuidanceMarkers`)**: Any occurrences of `---RSI-GUIDANCE-BEGIN---` or `---RSI-GUIDANCE-END---` inside memory titles, bodies, target strings, or probe outputs are stripped (`---[SANITIZED-RSI-MARKER]---`) before printing to `stdout`.
2. **Zero Dynamic Interpolation (`renderCliGuidance`)**: The guidance block itself contains **only** static template instructions, a regex-sanitized `receiptId` (`[A-Za-z0-9_.-]`), and a strict enum `verdict` (`PASS | FAIL | INCONCLUSIVE`). Dynamic values (`target`, `probe`, `title`, `rule`, `failure`) are never interpolated inside the guidance block.

---

## 3. Regression Probe Synthesis and Replay Security Model

### 3.1 Automatic Probe Synthesis (`.rsi/probes/<memory_id>.json`)

Whenever a `VERIFIED` memory entry carrying a `verifyCommand` (or a `### Re-check Command` section, or a `probe` bound to a consumed `PASS` receipt) is committed to a workspace-backed `MemoryBank` via `MemoryReconciler.reconcileAndCommit`, `synthesizeRegressionProbe` automatically writes `.rsi/probes/<memory_id>.json`:

```json
{
  "memoryId": "always-check-null-input",
  "target": "src/parser.js",
  "probeCommand": "node --test tests/parser.test.mjs",
  "expectedExitCode": 0,
  "createdAt": "2026-11-10T00:00:00.000Z"
}
```

### 3.2 Mandatory Replay Safety Invariants

Executing `rsi regression` (CLI) or `rsi_verify({ run_regression: true })` (DSH Tool) replays all probes in `.rsi/probes/*.json` under `VerifierRuntime.runRegression(workdir, options)`:
- **Secondary Allowlist Enforcement**: Every `.rsi/probes/<id>.json` file is treated as untrusted input on disk. Before execution, `runProbe` re-validates `probeCommand` against `validateProbeCommand` (`probe-policy.js`). Any probe containing disallowed binaries, shell operators (`;`, `&&`, `||`, `|`, `` ` ``, `$()`), or dangerous flags (`node -e`, `git -c`, `python -c`) is rejected (`blocked: true`) and recorded in the regression report without spawning a process.
- **Sequential Execution & Bounded Timeout**: Probes execute sequentially with a default per-probe timeout of `REGRESSION_PROBE_TIMEOUT_MS = 60000` (60 seconds). A timeout or failure in one probe is recorded in `results[]` and does not abort the remaining probes.

---

## 4. Workspace Snapshot Guard and Optional Docker Escape Hatch

### 4.1 Workspace Snapshot Guard (`captureWorkspaceSnapshot` / `compareWorkspaceSnapshots`)

To prevent verification probes from silently mutating the repository (violating E3 read-only verification), `VerifierRuntime.runProbe` captures `git status --porcelain` before and after probe execution:

- **Clean Git Workspace (`workspace_snapshot: 'clean'`, `workspace_polluted: false`)**: The working tree status before and after the probe is identical.
- **Polluted Git Workspace (`workspace_snapshot: 'dirty'`, `workspace_polluted: true`)**: The probe modified tracked files or left untracked files behind. Both the probe result and the cryptographic `verification_receipt` embed `wp: true` and `ws: "dirty"`.
- **Non-Git Directory Fallback (`workspace_snapshot: 'skipped_non_git'`, `workspace_polluted: false`)**: When `workdir` is not inside a Git work tree (or `git` is unavailable), snapshot comparison is skipped and recorded honestly as `'skipped_non_git'` (never falsified as `'clean'`).

### 4.2 Optional Docker Read-Only Container Escape Hatch (`--sandbox=docker`)

For environments requiring OS-level filesystem isolation beyond command allowlisting, `VerifierRuntime` supports `sandbox: 'docker'` (`rsi verify --sandbox=docker` or `rsi regression --sandbox=docker`):
- Mounts the workspace read-only (`--read-only -v <workdir>:/workspace:ro --tmpfs /tmp --workdir /workspace`).
- **Invariant**: Even when `sandbox: 'docker'` is enabled, `validateProbeCommand` allowlist checks are still enforced prior to spawning `docker run`.

---

## 5. v0.5.0 Adaptive Exploration, Team Attestation & Causal Branch Reconciliation

### 5.1 Adaptive Facet Discovery (`lib/core/exploration.js`)

In previous versions, broad exploration (`rsi explore`) operated on a fixed set of five generic facets. In v0.5.0:
- **Zero-Dependency Multi-Stack Manifest Detection (`detectTechStack`)**: Automatically checks workspace filesystem manifests (`package.json`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `requirements.txt`, `Dockerfile`, `pom.xml`, `Makefile`) using pure Node.js synchronous filesystem calls.
- **Probe Policy Compliance Guarantee**: All suggested verification probe commands for detected stacks are filtered through `DEFAULT_PROBE_POLICY.check()`. Commands that mutate state (`npm run build`) or fail allowlists (`docker build`) are strictly excluded, ensuring agents never receive blocked probe recommendations.
- **Prompt Injection Sanitization**: Script names and dependencies parsed from untrusted workspace manifests (such as `package.json` scripts) are sanitized to alphanumeric identifier characters (`[a-zA-Z0-9_:.-]`) before interpolation into exploration prompts.

### 5.2 Ed25519 Team Attestation & TOFU Key Pinning Model (`lib/core/integrity.js`)

To enable verified lessons to be shared across team members via Git while maintaining zero prompt-injection risk:

1. **Trust Anchor Isolation**:
   - Storing public keys solely in workspace `.rsi/trusted_pubkeys.json` creates a vulnerability where an attacker's PR could bundle both an attacker's public key and a signed malicious memory.
   - **Resolution (TOFU Local Pinning)**: A public key in `.rsi/trusted_pubkeys.json` is ONLY treated as trusted if its SHA-256 fingerprint is explicitly pinned in the local user's global directory (`~/.dsh/storages/rsi/pinned_pubkeys.json`). Pulling a new key from Git leaves it in `UNPINNED - PENDING APPROVAL` status until the local user explicitly runs `rsi trust-key <key-id|fingerprint>`.
   - Workspace `.rsi/` should be protected via `CODEOWNERS` in team repositories.
2. **Explicit Attestation Intent vs Agent Distillation**:
   - Agent-distilled memories saved via standard `save()` do NOT automatically receive Ed25519 signatures.
   - Ed25519 team signatures are attached ONLY upon explicit human/lead review via `rsi trust <id> --team` (or programmatic `teamSign: true`).
   - Generating a team key with `rsi team-keygen` stores the private key exclusively in the user's global home directory and does not alter the workspace unless `--add-to-workspace` is explicitly requested.
3. **Payload v3 & Anti-Downgrade Protection**:
   - Payload v3 signs structural metadata: `id`, `title`, `category`, `tags`, `verified`, `confidence`, `status`, `last_validated_at`, `created_at`, `supersedes`, `superseded_by`, `preconditions`, `team_signer`, and `content`.
   - Entries carrying v3 metadata cannot fall back to legacy v2/v1 payloads, preventing metadata tampering and cryptographic downgrade attacks.
   - Verified `team_signer` displayed in `list` is derived strictly from public key ring verification, never from unverified markdown frontmatter.
4. **Stale Signature Stripping**:
   - Whenever a memory entry is mutated (such as when marked `SUPERSEDED` by conflict resolution), the existing team signature is verified against the mutated content. If invalid, the stale signature and signer are stripped to prevent invalid signatures in Git.

### 5.3 3-Way Causal Branch Merging (`lib/core/reconciliation.js`)

When new empirical evidence qualifies rather than refutes an earlier rule:
- **Discriminator Key Verification (`canMergeBranches`)**: Branches must share at least one discriminator key (e.g., both partition on `os` or both on `node`). Mutually disjoint keys (such as `os: darwin` vs `node: 18`) are rejected from branch merging and handled as distinct entries or supersession.
- **Polarity Conflict Protection (`hasPolarityConflict`)**: Evaluates negation and prohibitive tokens across rule texts (`not`, `no`, `never`, `avoid`, `切勿`, `禁止`, etc.). When rules exhibit opposing polarities (e.g. "Do use X" vs "Do not use X"), branch merging is strictly blocked, falling back to supersession/conflict resolution.
- **Structured Preconditions (`preconditions: [...]`)**: Compatible branches are unified into a JSON list and rendered into a human-readable markdown branch table with provenance `rule_ref` pointers.
