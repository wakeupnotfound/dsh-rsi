---
id: "team-memory-trust-anchor-boundary-and-tofu-pinning"
title: "Team Memory Trust Anchor Boundary and TOFU Pinning"
category: "workflow"
tags: ["distilled"]
verified: true
confidence: "VERIFIED"
status: "ACTIVE"
last_validated_at: "2026-11-28T15:14:38.450Z"
created_at: "2026-11-28T15:14:38.453Z"
updated_at: "2026-11-28T15:15:02.731Z"
signature: "9e86db5726cf2d541e45455ca245bc62e0340dfee21b4bd95df737b3b58f1b4c"
team_signature: "wALzZhZUR__An3HdrEwQQhktidddjX7gTi4FoycoqcUVxXEdIShMhoBl_WtyvX9vl4UCK2HOhDQ_RpoTgklLDA"
team_signer: "wakeupnotfound"
---
### Preconditions & Context
Ed25519 team attestation in shared Git repositories

### Proven Rule / Recommended Action
Workspace trusted_pubkeys.json keys must be pinned locally via TOFU in user global storage; plain save() must not auto-sign team key; payload v3 must cover preconditions, superseded_by, and team_signer, and mutations must strip stale team signatures

### Pitfall / Failure Mechanism
N/A

### Evidence
npm test passed 51/51; pinned trust verification passed all tamper/unpinned/stale-signature checks

### Re-check Command
`npm test`
