# OTA & CI/CD Security Hardening

Protecting Qwalla's highest-impact attack surface: the over-the-air update
pipeline. A published JS bundle runs on every user's device, so whoever can
publish an OTA can steal keys or rewrite transactions without touching the
chain's cryptography. This document records what changed, the verification
evidence, the exact manual steps still required, and the residual risks.

> Status: code/workflow changes merged to master (PR #45). Branch protection +
> secret scanning/push protection are **applied**. The production Environment
> **approval gate is NOT yet armed** — the first config left `reviewers:[]` and
> must be re-applied via §3a (JSON body) and verified. The private-key Environment
> secret and a new signed store build remain **owner actions** (below).
> Code signing is configured but UNPROVEN until a build rejects a bad update (§7).

---

## 1. What changed (committed)

| Phase | Change | File |
|---|---|---|
| 1 — Containment | Removed auto-publish on push to master. Production OTA now runs **only** on manual `workflow_dispatch`, in the **`production` GitHub Environment** (approval gate), least-privilege token, and **fails closed if no signing key is present** (can't ship unsigned). | `.github/workflows/eas-update.yml` |
| 2 — Code signing | Configured EAS Update code signing. `app.json → updates.codeSigningCertificate: ./certs/certificate.pem` + `codeSigningMetadata`. The build embeds the public cert; the client **verifies every update's signature** and rejects unsigned/tampered ones. | `app.json`, `certs/certificate.pem` |
| 2 — Key hygiene | Private key material git-ignored (`keys/`, `*private-key*.pem`); only the **public** cert is committed (explicit `!certs/certificate.pem` exception to the broad `*.pem` ignore). | `.gitignore` |
| 4 — CI hardening | All GitHub Actions pinned to **full commit SHAs**; least-privilege `permissions: contents: read` on `ci.yml` + `eas-update.yml`; added an informational runtime-dependency `npm audit` job. | `ci.yml`, `eas-update.yml`, `mac-desktop.yml` |

Verified: no `pull_request_target` anywhere (the dangerous pattern); no private
key in the committed tree.

### Code-signing material
- **Certificate** (public, committed): `certs/certificate.pem`
  - SHA-256 fingerprint: `86:50:D8:F4:38:DF:71:8E:CF:21:56:E5:F3:E9:E3:F5:19:3C:9B:DC:4E:DB:23:AF:07:27:DF:5A:E9:55:F2:31`
  - Validity: 2026-11-17 → **2036-11-17** (rotate before expiry)
- **Private key** (secret, git-ignored, local only): `keys/private-key.pem`
- `codeSigningMetadata`: `{ keyid: "main", alg: "rsa-v1_5-sha256" }`

---

## 2. Private-key storage, backup & rotation — **do this first**

The private key lives ONLY at `keys/private-key.pem` on this machine and is
git-ignored. If it leaks, an attacker can sign malicious updates. If it is lost,
you can no longer publish updates to the current signed binaries (you must ship a
new build with a new cert).

1. **Back it up** to a secrets manager (1Password / Bitwarden / a hardware-backed
   store). Keep it out of email, Slack, cloud drives, and any repo.
2. **Add it as an `production` *Environment* secret** (NOT a plain repo secret) so
   only the approved `eas-update.yml` job — which runs in the `production`
   Environment — can read it. A repo-wide secret is readable by *every* workflow;
   an Environment secret is gated behind the same approval as the deploy.
   - Settings → Environments → production → Environment secrets → Add secret
   - Name: `EXPO_UPDATES_PRIVATE_KEY`
   - Value: the full contents of `keys/private-key.pem` (including the
     `-----BEGIN/END PRIVATE KEY-----` lines)
   - Or via CLI: `gh secret set EXPO_UPDATES_PRIVATE_KEY --env production < keys/private-key.pem`
   - **Caveat:** an Environment secret narrows *access*, but it does not make an
     approved-but-malicious workflow safe. The key's real protection is keeping it
     out of the repo and guarding `.github/workflows/**` changes as strictly as app
     code (branch protection + review of workflow diffs).
3. **Rotation** (do before the 2036 expiry, or immediately if the key is ever
   suspected compromised): regenerate the pair, re-configure, ship a new build,
   and update the secret:
   ```
   npx expo-updates codesigning:generate --key-output-directory keys \
     --certificate-output-directory certs --certificate-validity-duration-years 10 \
     --certificate-common-name "RougeChain Technologies LLC"
   npx expo-updates codesigning:configure --certificate-input-directory certs --key-input-directory keys
   gh secret set EXPO_UPDATES_PRIVATE_KEY < keys/private-key.pem
   ```
   Then rebuild + resubmit (the new cert must reach users in a store build before
   updates signed by the new key will verify on their devices).

---

## 3. GitHub protection to apply (owner action)

These re-add the human gate that auto-OTA removed. Public repo → Environments and
branch protection are available. **Solo-maintainer caution:** do NOT require PR
reviews if you're the only maintainer (you can't approve your own PR → you lock
yourself out). The **Environment approval gate** is the safe control for a solo
maintainer (you can approve your own deployments).

### 3a. Production Environment + approval gate (the key control)
**Gotcha found in verification:** `gh api -F 'reviewers[][id]=…'` form-encoding does
NOT attach reviewers to this endpoint — it silently creates the environment with
`"reviewers":[]` (an *unarmed* gate that looks configured but approves nothing).
You MUST send a JSON body. Also set `can_admins_bypass:false` (else an admin just
skips the gate) and `prevent_self_review:false` (else a solo maintainer who starts
the deploy can't approve it — self-lockout).

Write this to `env-prod.json`:
```json
{
  "wait_timer": 0,
  "prevent_self_review": false,
  "can_admins_bypass": false,
  "reviewers": [
    { "type": "User", "id": 205371434 },
    { "type": "User", "id": 37160508 }
  ],
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true }
}
```
(Both accounts listed because the repo is owned by `cyberdreadx` [205371434] while
the local `gh` CLI authenticates as `rougecoin-project` [37160508] — only ONE needs
to approve, so either login can clear the gate. Drop the one you don't control.)
```
gh api -X PUT repos/cyberdreadx/Qwalla/environments/production --input env-prod.json
# Restrict which branch the OTA can deploy from (master only):
gh api -X POST repos/cyberdreadx/Qwalla/environments/production/deployment-branch-policies \
  -f 'name=master' -f 'type=branch'
```
Then VERIFY it actually armed (do not trust the PUT's 200):
```
gh api repos/cyberdreadx/Qwalla/environments/production \
  --jq '{admins_bypass:.can_admins_bypass, rule:(.protection_rules[]|select(.type=="required_reviewers")|{prevent_self_review,reviewers:[.reviewers[].reviewer.login]})}'
# expect: admins_bypass:false, reviewers:[...non-empty...], prevent_self_review:false
```
Effect: running the OTA workflow pauses until a required reviewer approves, from
master only, with no admin bypass. A compromised developer account can't publish
alone. **This is CI-publish only** — see §7: a laptop with the Expo token can still
`eas update` outside CI and skip this gate entirely.

### 3b. Branch protection on master
```
# Keep the status check; enforce it on admins too; (reviews only if you add a 2nd maintainer).
gh api -X PUT repos/cyberdreadx/Qwalla/branches/master/protection \
  -H "Accept: application/vnd.github+json" \
  -F 'required_status_checks[strict]=true' \
  -F 'required_status_checks[contexts][]=install + typecheck' \
  -F 'enforce_admins=true' \
  -F 'required_pull_request_reviews=null' \
  -F 'restrictions=null'
# When a 2nd maintainer exists, require review:
#   -F 'required_pull_request_reviews[required_approving_review_count]=1'
#   -F 'required_pull_request_reviews[dismiss_stale_reviews]=true'
```
`enforce_admins=true` means even admins must pass CI — reversible if it becomes
inconvenient. Leaving `required_pull_request_reviews=null` avoids the solo
lockout; turn it on once a second reviewer exists.

### 3c. Native secret scanning + push protection (free, public repo)
```
gh api -X PATCH repos/cyberdreadx/Qwalla \
  -F 'security_and_analysis[secret_scanning][status]=enabled' \
  -F 'security_and_analysis[secret_scanning_push_protection][status]=enabled'
```

---

## 4. `EXPO_TOKEN` scope & default-permissions review (Phase 4)

- **Scope the Expo token.** The OTA workflow needs publish rights only. In
  expo.dev → Account → Access tokens, prefer a token scoped to this project /
  update-publishing rather than a full account token. Rotate it periodically and
  immediately if CI logs are ever exposed.
- **Default workflow token.** `ci.yml` and `eas-update.yml` now declare
  `permissions: contents: read`. Consider also setting the **repo-wide** default
  to read-only: Settings → Actions → General → Workflow permissions →
  "Read repository contents and packages permissions". `mac-desktop.yml` keeps
  `contents: write` (needs it for `gh release upload`) — that's explicit and
  scoped to that workflow.
- **Restrict production secrets to the deploy workflow.** `EXPO_UPDATES_PRIVATE_KEY`
  and `EXPO_TOKEN` are only referenced by `eas-update.yml`; the Environment gate
  (3a) further ensures they're only usable after approval.

---

## 5. Migration — how existing users move to signed updates

**No breakage for current users.** A client built WITHOUT the cert (every current
store install) ignores update signatures and keeps accepting updates exactly as
before. A client built WITH the cert verifies and rejects unsigned/tampered ones.
Signed updates are accepted by both. So the rollout is safe and gradual:

1. **Ship a new store build** that embeds the cert (the cert is a build-time
   artifact → OTA alone can't deliver it). Recommend bumping `expo.version` so
   it's a clean new runtime/build. Submit to App Store + Play.
2. From now on, **only publish SIGNED updates** (the workflow enforces this).
3. As users update to the new build, their devices begin rejecting any
   unsigned/tampered update. Users on the old build are unaffected until they
   update.
4. **Stale-update note:** the last *unsigned* production update currently on the
   channel would be rejected by a new cert-binary (which falls back to its
   embedded bundle) — publish a fresh signed update after the new build is live so
   the channel's newest update is signed.

---

## 6. Validation evidence

- `eas-update.yml` has **no `push` trigger** → an ordinary `git push` to master
  can no longer publish to production. (Phase 5: verified by grep — see below.)
- `app.json` → `updates.codeSigningCertificate: ./certs/certificate.pem`,
  `codeSigningMetadata.alg: rsa-v1_5-sha256`.
- `git check-ignore keys/private-key.pem` → ignored; `certs/certificate.pem` →
  tracked; staged diff contains no `BEGIN … PRIVATE KEY`.
- All Actions pinned to SHAs (`grep "uses: .*@v[0-9]"` → none).
- `tsc --noEmit` clean; full test suite green.

**Signed-vs-unsigned runtime rejection** can only be fully proven on a build that
embeds the cert: build a dev/preview client, publish one signed update (accepted)
and one unsigned/tampered update (expect the client to reject it and keep its
current bundle). This requires a native build and is listed under manual steps.

---

## 7. Residual risks / not-yet-done

- **Code signing is CONFIGURED, not OPERATIONAL.** No cert-embedding build has
  shipped and no build has *demonstrably rejected* an unsigned/tampered update yet.
  Until that end-to-end rejection is shown on a real build, treat signing as
  unproven. **Do NOT re-enable production OTA publishing until (a) the signed build
  is released and (b) a compatible test build has visibly rejected an unsigned or
  tampered update.**
- The protection is only **real once the new signed build is in users' hands** —
  until then the current installed binaries have no embedded cert and still accept
  unsigned updates exactly as before.
- **The Environment gate only covers CI publishing.** It gates `eas-update.yml`.
  Anyone holding a valid `EXPO_TOKEN` can run `eas update --channel production` from
  a laptop and bypass the GitHub approval entirely. Compensating controls: keep
  `EXPO_TOKEN` scoped + rotated (§4), store it ONLY as a `production` Environment
  secret, and never paste it into a local shell. There is no server-side "only CI
  may publish" switch in EAS — token custody IS the control for the out-of-band path.
- **Approval gates can look armed but be empty — always verify.** On first config
  via form-encoded params the `production` Environment came back with
  `"reviewers":[]` and `can_admins_bypass:true` (i.e. no gate at all) despite a 200.
  Re-run the §3a verify `--jq` after ANY change and confirm reviewers is non-empty.
- `required_pull_request_reviews` is intentionally **off** (solo-maintainer
  lockout) — a single trusted developer can still push to master; the Environment
  approval gate is the compensating control for *production publish*.
- The runtime `npm audit` job is **informational** (doesn't block) — tighten to a
  gate once runtime deps are clean.
- `EXPO_TOKEN` scope/rotation is a manual Expo-side action (can't be verified from
  the repo).
- Code signing protects OTA JS only — it does not protect the **store binaries**
  themselves (those rely on Apple/Google signing) or the backend/RPC surfaces,
  which are separate audits.

---

## Manual steps checklist (owner)

- [ ] Back up `keys/private-key.pem` to a secrets manager; confirm it's NOT in git.
- [ ] `gh secret set EXPO_UPDATES_PRIVATE_KEY --env production < keys/private-key.pem`
      (Environment secret, NOT a repo-wide secret — §2.)
- [x] §3b branch protection (`enforce_admins=true`, checks required) — applied.
- [x] §3c secret scanning + push protection — applied.
- [ ] **§3a production Environment gate — RE-ARM: first attempt left `reviewers:[]`
      and `can_admins_bypass:true` (unarmed). Apply the JSON-body PUT, then run the
      verify `--jq` and confirm reviewers is non-empty + admins_bypass:false.**
- [ ] Scope + rotate `EXPO_TOKEN`; set repo default workflow token to read-only (§4).
- [x] Merge `security/ota-cicd-hardening` to master — done (PR #45).
- [ ] Build + submit a new store build (cert embedded); then publish a fresh
      signed update and test accept/reject on a cert-build (§5, §6). **Do not
      re-enable production OTA until this rejection is demonstrated (§7).**
