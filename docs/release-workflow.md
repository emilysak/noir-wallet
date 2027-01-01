# Noir Wallet CI/CD and Release Workflow

This runbook covers V2 extension previews, Beta releases, and production candidates on `main`. [Extension CI](../.github/workflows/extension-ci.yml) creates PR previews. [Prepare Extension Release](../.github/workflows/extension-release.yml) builds manual Betas and automatic release candidates; [Publish Accepted Extension](../.github/workflows/publish-extension.yml) promotes an accepted production artifact and optionally submits it for Chrome Web Store review. SDK staging and final store go-live remain separate manual operations. The [documentation workflow](../.github/workflows/docs.yml) validates documentation without deploying it.

On repeated PR pushes, SDK and documentation verification reuse a prior successful run only when the target branch commit and relevant inputs are unchanged. A failed, cancelled, or incomparable run performs the checks again.

## Branches and Versions

- Feature and fix PRs merge into `main`. PRs that change extension code, tests, WASM, or related build and test inputs automatically run Extension CI. New commits cancel older runs for the same PR. Changes limited to Markdown documentation, SDK source, or unrelated tooling do not start Extension CI.
- To prepare a V2 Beta, dispatch `extension-release.yml` from the `main` workflow branch with mode `beta` and `source_ref=main`. The workflow builds that dispatched commit; required `confirm_sha` checks it against the reviewed full SHA. Publishing is controlled by that manual run's `publish_beta` input; see [Routine Previews](#routine-previews).
- `v1` retains the frozen V1 source. New development targets `main`; V1 packages are no longer built or published. Merging a same-repository `release/X.Y.Z` PR into `main` builds an RC only. Publishing a stable release requires separate manual promotion.
- The production extension has one ZIP with runtime Mainnet/Testnet Mode. `NETWORK_MODE=testnet` is reserved for isolated local test builds, not a second release package.

## Verification and Build

For matching pull requests, [Extension CI](../.github/workflows/extension-ci.yml) runs the [extension boundary checks](mutil-chain/architecture/extension-boundaries.md#enforced-boundaries) even when a preview is reusable. The target branch determines the remaining steps:

- `prelease-*`: Run `pnpm test` without building previews.
- `main` and `release/**`: Run `pnpm test` when no preview can be reused for the tested merge commit. Build only missing requested previews.

To run the offline suite and a default extension build locally:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm build:extension
```

`pnpm test` runs the wallet's offline suite; see [contributor verification](../CONTRIBUTING.md#verification) for suite organization and commands. Browser projects run through `pnpm test e2e <project>` for local verification; they are not CI or release gates. The extension build verifies both packaged Zcash and Multichain WASM integrity manifests and excludes E2E-only files. The `production-dist` project uses test RHEA and History settings and produces a local `dist/` that must not be published. For browser, MV3, storage, hardware, or network changes, maintainers should run the relevant local tools according to risk.

Default extension builds write `packages/extension/dist/`; the HMR development server writes `dist-dev/`; isolated browser and Testnet verification builds write `e2e-dist/<profile>/`. Keep these outputs separate. Do not delete an active HMR or browser-test directory, and never submit a test-only build as a release package.

Repository-branch PR previews use `BUILD_CHANNEL=beta`. Fork PRs upload development builds without repository secrets. CI reads `RHEA_SEND_ACCESS_TOKEN` for Send and `RHEA_SWAP_ACCESS_TOKEN` for Swap. [Extension Public Preview Config](../.github/workflows/extension-preview-config.yml) publishes both with `EVM_HISTORY_API_ORIGIN` from `main` as an Actions artifact consumed by fork CI. Use tokens approved for public distribution because both are visible in the config artifact and built ZIP. After changing these variables, run that workflow on `main` before starting a new fork preview. Preview packages are not production candidates. `EVM_HISTORY_API_ORIGIN` may override the default public History proxy origin; it must be a credential-free HTTPS origin without a path or query. The Worker API key stays in a Worker secret and is not passed into the extension build.

The default V2 build enables Zcash, EVM, and NEAR networks. Bitcoin, Solana, and Dash remain deferred; their chain-selection entries show **Coming soon** and cannot start wallet operations. Use the default feature flags when preparing this Beta. Explicit `ENABLED_CHAIN_FEATURE_FLAGS` values are available for isolated implementation checks and must match their Playwright build profile; they do not change the default release scope.

The public History proxy serves EVM history, token discovery, and icons. The client selects History adapters across chains; other chains request their own data sources directly. See the [Activity architecture](mutil-chain/architecture/transaction-lifecycle.md#6-local-first-activity-merge) for routing and cache fallback, and [History proxy deployment](#history-proxy-deployment) for client verification.

Private broadcast uses the separate `/v1/zero-indexer-endpoints` endpoint on `https://rpc.zknoir.com`, maintained in `packages/rpc-registry/src/zero-indexer-registry.ts`. Broadcast nodes are excluded from the scheduled synchronization-RPC monitor. For managed node changes, including rollbacks, advance `updatedAt`, deploy the registry alone, and verify the response. The extension refreshes automatically and ignores lists older than its cache or bundled defaults. If the registry is unavailable, the extension uses its cache or bundled broadcast nodes. Wallet settings and recovery behavior are documented in the [broadcasting guide](../packages/docs/content/docs/wallet-guide/install-and-setup.mdx#transaction-broadcasting).

The V2 Beta contains one ZIP for both runtime network modes, `SHA256SUMS`, and Release notes with its source commit. The manual workflow builds the dispatched `main` commit and publishes the verified artifact in a separate write-scoped job. Release builds always use production services. Preview metadata records the service environment, full version, and tested merge commit.

### Historical Releases

The SDK is maintained in `packages/sdk/` with its own version and [npm staging process](#sdk-npm-staging). For historical stable wallet Releases migrated from [the SDK repository](https://github.com/NoirWallet/noir-wallet-sdk/releases), copy the binary assets byte-for-byte and link each original Release in the migration notes. Preserve wallet source commit links where the original notes provide them, pointing old `NoirWallet/noir-wallet` commit URLs to `NoirWallet/noir-wallet-private` with the same SHA; do not infer missing wallet source commits from the SDK Release target. Migration tags in this repository point to its initial commit (`5d7fcf4`); their source archives are not snapshots of the historical wallet source. This workflow does not modify those Releases.

The wallet source repository is public. Use its Releases for current wallet downloads; existing Releases in the former SDK repository remain historical mirrors. The wallet download and repository entry points are [wallet builds](https://zknoir.com/beta/versions) and [wallet source](https://zknoir.com/github); see the [website build configuration](../README.md#build).

## WASM Package Updates

WASM source and releases are maintained separately. V2 commits complete packages for Zcash at `packages/extension/src/wasm/zcash/` and Multichain at `packages/extension/src/wasm/multichain/`. Each contains a `wasm-integrity.json` with source, ABI, build-tool versions, and artifact hashes. Upstream releases do not automatically update the wallet; ordinary builds and merges use these committed packages without rebuilding or synchronizing WASM. Merges do not amend commits.

For an intentional upgrade, select an upstream release and update the relevant engine's source/build/ABI pins and compatibility checks in this wallet repository. Use a clean separate source checkout at the pinned full commit. The explicit local commands rebuild with the checked tool versions and generate the complete package and integrity manifest:

```bash
pnpm sync-wasm-pkg -- --source <zcash-checkout>
pnpm sync-multichain-wasm-pkg -- --source <multichain-checkout>
```

Run only the command for the engine being updated. These commands build fresh output; they do not import an existing `pkg/`. They reject dirty source checkouts, mismatched commits, and mismatched tool versions. Check the sync script for its pinned tools and optional local tool paths before running it.

Develop and test the extension against the generated package, then submit its complete files, integrity manifest, updated pins, and related extension changes in one PR targeting `main`. Include the upstream version and checks performed. Never submit only TypeScript bindings without their matching loader, binary, and support files. Run the [verification and build commands](#verification-and-build); the build checks both engine manifests without access to the source repositories.

## Routine Previews

For [preview-eligible PRs](#verification-and-build) from this repository, previews default to production services. Apply `build:staging` to request only staging services or `build:both` to request both (`build:both` takes precedence). Changing either label requests missing builds. The [preview reporter](../.github/workflows/extension-preview-comment.yml) runs from trusted `main` and keeps matching downloads in one comment. Each service retains up to two recent packages. Forks receive a single public development preview. Neither label changes the wallet's Mainnet/Testnet setting.

Create both labels and set `STAGING_RHEA_SEND_ACCESS_TOKEN` and `STAGING_RHEA_SWAP_ACCESS_TOKEN` as public-distribution Actions variables before requesting staging. They never fall back to production tokens. Only assign the same values if approved for both services. For local development, set `SERVICE_ENV=staging` and use the matching `RHEA_SEND_ACCESS_TOKEN` and `RHEA_SWAP_ACCESS_TOKEN` in `packages/extension/.env.local`. The public API and contract pairs are maintained in [service environments](../packages/extension/src/config/service-environments.ts).

1. Open a PR against `main` and check **Extension CI**. After a successful run, including any required fork workflow approval, download the preview package from its PR comment or **Actions → Extension CI**. Downloads require GitHub sign-in and repository access and expire after three days. Rerun Extension CI for the current PR commit if the package expires. Use fork builds only in a separate browser profile with a test wallet; never import a real recovery phrase.
2. Run `gh workflow run extension-release.yml --ref main -f mode=beta -f source_ref=main -f confirm_sha=<reviewed-full-SHA> -F publish_beta=false` to build without publishing. The selected source must match the dispatched and current `main` commit. Set `publish_beta=true` to create its public GitHub prerelease. A mismatched `confirm_sha` stops the build.
3. Check Mainnet and Testnet Mode separately in a real isolated MV3 extension. Verify unavailable chain selectors and V1 Golden Profile upgrade compatibility using the same default flags as the Beta. Run browser and external-service checks locally; the workflow does not run them.

Set the extension package version to `2.0.0-beta.N` and add its matching `CHANGELOG.md` section. Chrome manifest versions remain numeric (`2.0.0`); `version_name` carries the Beta suffix. Product notes in `packages/web/public/changelog.json` use the numeric manifest version and keep `notifyUpdate: false` for this Beta. The workflow publishes `v2.0.0-beta.N` with ZIP `noir-wallet-v2.0.0-beta.N.zip` and notes from that section. Increment `N` for each public Beta.

## Production Release

### Release notes

`CHANGELOG.md` holds developer-oriented GitHub Release notes; `packages/web/public/changelog.json` holds the concise notes shown on the website and in the wallet. The wallet offers a restart for every update Chrome has downloaded. Set `notifyUpdate: true` to include an important release's notes when users skip over it. The prompt shows the offered version and these intervening releases, newest first. Give each meaningful user-visible feature or important fix its own bullet, but combine minor fixes where appropriate. Do not pad the list or include internal refactors, tests, CI, or dependency updates unless they materially affect users. Keep the wording plain and specific. The changelog schema permits 1–8 bullets of at most 120 characters each; verify the current schema before changing this format.

### 1. Prepare and review the release source

Create a temporary `release/{version}` branch from the source you intend to ship. Open a preparation PR for review. For a selective release that must exclude changes already on `main`, use the verified stable source commit or production source tag, cherry-pick the required fixes, and use manual candidate preparation without merging that source into `main`.

1. Set a new version in `packages/extension/package.json`, for example `2.0.0`, and use branch `release/2.0.0`.
2. Add exactly one nonempty `## [2.0.0]` section to `CHANGELOG.md`.
3. Add the matching user-facing update entry in `packages/web/public/changelog.json`, following the [release notes rules](#release-notes).

Review the exact diff against the stable baseline and run the [verification and build commands](#verification-and-build). There is one extension ZIP for both runtime network modes.

### 2. Build and accept the production candidate

Merge the reviewed `release/2.0.0` PR into `main`. **Prepare Extension Release** pins and builds the commit that landed on `main`; the PR branch may be deleted after merge. Ordinary commits on `main` do not build a candidate.

For a selective release or manual fallback, run **Prepare Extension Release** from `main` with `mode=candidate`, `source_ref=release/2.0.0`, and the full reviewed release branch HEAD as `confirm_sha`. Keep that branch unchanged until publication completes.

After all jobs succeed, open the `v2.0.0-rc.…` prerelease on the repository's Releases page or follow the download link in the run summary. Download its multichain ZIP and `SHA256SUMS`, check the hash, and validate both runtime network modes. The same files remain available in the final Actions artifact. Use these ZIPs, not a local rebuild or a previous Beta. Keep the run ID, attempt, and full source SHA from the prerelease notes or run summary for promotion. See [review responsibilities](../CONTRIBUTING.md#verification).

### 3. Promote the accepted artifact

After acceptance, open **Actions → Publish Accepted Extension → Run workflow** from `main`. Leave `operation=publish` selected and enter `confirm_version` (the accepted version without `v`, e.g. `2.0.0`), `candidate_run_id`, `candidate_run_attempt`, and `confirm_sha`. Publication stops if the version does not match the accepted artifact.

The workflow verifies the candidate's origin before creating the GitHub Release and `v2.0.0` tag. It downloads and publishes the accepted ZIPs without rebuilding. With store automation enabled, separate `sign`, `upload`, `submit`, and `notify` jobs then process the production ZIP.

### 4. Check publication

Confirm **Publish Accepted Extension** succeeded. In the wallet repository's Releases page, check the source tag/commit, Latest status, the expected ZIP assets, and release notes. Download `SHA256SUMS` beside the ZIPs and run `sha256sum --check SHA256SUMS` (or `shasum -a 256 --check SHA256SUMS` on macOS). Compare those hashes with the accepted candidate. Forks and private repositories other than `NoirWallet/noir-wallet` retain build artifacts only.

### 5. Submit to Chrome Web Store

When `CWS_AUTOMATION_ENABLED=true`, the promotion signs the accepted production ZIP (`noir-wallet-v{version}.zip`) into a CRX3 package without rebuilding it, uploads the CRX, submits it with `STAGED_PUBLISH`, `skipReview=false`, and `blockOnWarnings=true`, then sends the result to the configured Slack channel. The signed CRX and stage intent/result receipts are separate 30-day Actions artifacts, not GitHub Release assets. Each external write has a persisted intent first; an unconfirmed result is not blindly retried.

Check the workflow's `sign`, `upload`, `submit`, and `notify` results, ZIP and CRX checksums, and the Developer Dashboard status. A successful submission means the item is awaiting review or staged; it is not live. After approval, verify the version, permissions, and release notes in the Dashboard and publish it manually. [Chrome's deferred publication guidance](https://developer.chrome.com/docs/webstore/update#deferred_publishing_option) gives up to 30 days after approval before the staged submission returns to draft. Record the store publication time and retain the submission evidence; a matching version alone does not prove package correspondence. Historical migration tags remain subject to the [source limitations above](#historical-releases).

### Chrome Web Store setup

Store automation runs only for `NoirWallet/noir-wallet` and only when the repository variable `CWS_AUTOMATION_ENABLED` is `true`; unset or `false` keeps promotion limited to the GitHub Release. Set these values in `cws-production`:

| Type     | Name                             | Value                                                      |
| -------- | -------------------------------- | ---------------------------------------------------------- |
| Variable | `CWS_PUBLISHER_ID`               | Publisher ID of the production store account               |
| Variable | `CWS_EXTENSION_ID`               | `mfoghjbpfanobmnoemoepenjjcmfpmdn`                         |
| Variable | `CWS_SIGNING_PUBLIC_KEY_SHA256`  | Lowercase SHA-256 of the RSA public key in DER SPKI format |
| Variable | `GCP_PROJECT_ID`                 | Google Cloud project with Chrome Web Store API enabled     |
| Variable | `GCP_WORKLOAD_IDENTITY_PROVIDER` | Full Workload Identity provider resource name              |
| Variable | `GCP_SERVICE_ACCOUNT`            | Service account authorized for this store item             |
| Secret   | `CWS_SIGNING_PRIVATE_KEY`        | Existing PEM RSA CRX signing private key                   |
| Secret   | `CWS_SLACK_WEBHOOK_URL`          | Incoming Webhook bound to the intended Slack channel       |

Do not replace the existing signing key during setup. If store signing protection is enabled, retain its enrolled key; otherwise register the corresponding public key in Chrome Web Store before enabling automation. Verify its public key fingerprint against `CWS_SIGNING_PUBLIC_KEY_SHA256`; the CRX signing identity does not have to equal the store listing ID. Restrict the Workload Identity provider to this repository's numeric owner and repository IDs, `main`, the `publish-extension.yml` workflow, and `cws-production`. The workflow requests the `chromewebstore.readonly` scope for `check-auth` and the `chromewebstore` scope for upload and submission. Run [Extension Store Rehearsal](../.github/workflows/extension-store-ci.yml) on the PR and `operation=check-auth` successfully before setting `CWS_AUTOMATION_ENABLED=true`. The rehearsal runs release/store tests and transfers a synthetic CRX signed with a temporary key between runners; it uses no production credentials or package. Neither check proves a real upload, review submission, or Slack delivery.

Candidate packaging and promotion enforce:

1. The release branch name matches the numeric version in `packages/extension/package.json`. Automatic candidates pin the resulting `main` commit from the merged release PR; manual candidates pin the confirmed release branch HEAD.
2. The candidate uses production build settings and includes one multichain ZIP for both runtime network modes.
3. `CHANGELOG.md` has exactly one nonempty `## [version]` section for that version.
4. `packages/web/public/changelog.json` has a matching entry accepted by the wallet's release-notes parser.

Promotion additionally verifies a successful candidate workflow on this repository's `main`, the exact run attempt and artifact ID, artifact metadata, every ZIP checksum, and either the matching merged release PR or the unchanged manual release branch HEAD. A Beta or PR preview artifact cannot be promoted. Existing production tags are never moved, and published assets are never overwritten.

## Failure Recovery

- PR check/build failure: fix the source and update the PR; Extension CI builds the new commit automatically. An existing development artifact is not a release candidate.
- Missing Beta build input: configure the `RHEA_SWAP_ACCESS_TOKEN` and `RHEA_SEND_ACCESS_TOKEN` repository variables and rerun the manual workflow. Do not publish the PR development ZIP as Beta.
- Incorrect selected source: review the current `main` commit and dispatch again with its full SHA in `confirm_sha`; verify the source commit and checksums before publication.
- Beta publication failure: inspect the original run and any tag or Release it created before retrying. The workflow never reuses an existing tag; a failure after tag creation requires manual review and recovery rather than moving the tag or replacing its assets.
- Production publication failure: inspect the original candidate run, artifact, and any existing Release before retrying with the same accepted run, attempt, and SHA. Matching published assets are retained; conflicting or partial publication requires manual review. For an uncertain store upload or review submission, inspect the saved receipts and Developer Dashboard before retrying. Do not move a published tag, rebuild its package, or cancel review as a retry mechanism.
- To resume after an unconfirmed upload, upload the exact signed CRX from the original Actions run in the Developer Dashboard and verify that the draft is the candidate version and has no active submission. Dispatch **Publish Accepted Extension** again from `main` with the same candidate inputs and `manual_upload_crx_sha256` set to the SHA-256 of the file you uploaded. Keep the store draft unchanged while the workflow submits it for review with deferred publication. The workflow records your confirmation of the draft identity because the store API omits the draft checksum.

## SDK npm Staging

The SDK has its own version in `packages/sdk/package.json`. Before npm setup or merge, the [SDK PR workflow](../.github/workflows/sdk.yml) must pass its no-publication rehearsal: it checks and retains one tarball, then a separate read-only job validates that artifact, runs the npm CLI staging dry-run, and installs the same tarball as a consumer. The dry-run does not verify GitHub OIDC or npm server staging. The [SDK staging workflow](../.github/workflows/publish-sdk.yml) runs only in the public, non-fork `NoirWallet/noir-wallet` repository on `main`. Publication is manual: maintainers dispatch `operation=stage`, select the stable or Beta release line, and confirm the exact version and full source SHA. The workflow builds and tests the selected SDK and example, packs the SDK once, checks that tarball as an installed consumer, and retains the tarball and source metadata as an Actions artifact for up to 30 days. Its separate upload job uses the `sdk-npm` environment to stage that same tarball using npm trusted publishing with provenance; it does not directly publish a version or change npm dist-tags.

| Release line | Source branch | SDK versions                               | npm dist-tag |
| ------------ | ------------- | ------------------------------------------ | ------------ |
| `stable`     | `main`        | `2.x.y`, starting at `2.0.0`               | `latest`     |
| `beta`       | `main`        | `2.x.y-beta.N`, starting at `2.0.0-beta.1` | `beta`       |

V1 SDK publication is frozen. V2 stable candidates use `latest`; prereleases use `beta`. Approving the first V2 stable candidate moves `latest` from V1 to V2; pinned V1 versions remain available. Only the current commit of the selected source branch can start a candidate; unmerged branches cannot be staged. Subsequent jobs use that fixed source SHA. Source and workflow commits are recorded separately: npm provenance identifies the trusted `main` workflow commit, while the original candidate artifact binds the selected SDK source and package bytes. SDK releases do not require a simultaneous extension release; verify V1 compatibility before publishing V2 SDK ahead of the V2 extension.

### One-time npm setup

After the PR rehearsal passes and the workflow is merged to `main`, add a Trusted Publisher in the npm settings for `@noir-wallet/sdk` with GitHub owner `NoirWallet`, repository `noir-wallet`, workflow filename `publish-sdk.yml`, and environment `sdk-npm`. New configurations automatically allow `npm stage publish`; leave **Allow npm publish** and **Allow npm dist-tag** disabled. Create the GitHub `sdk-npm` environment and restrict deployment to `main`. Keep npm account two-factor authentication enabled for the maintainer who approves staging. Configure and validate a new Trusted Publisher within npm's two-day setup window; check the current npm settings before staging. The workflow uses npm CLI `11.21.1` and GitHub OIDC; do not add an npm access-token secret. After migration succeeds, review and remove obsolete Trusted Publishers or tokens for the former SDK repository.

After `SDK Gate` has run successfully, configure an additional ruleset for `main` only: require one approval, approval of the most recent reviewable push by another maintainer, and the `SDK Gate` check from GitHub Actions with the branch up to date before merging. Use no bypass actors. The SDK PR workflow runs for every PR to `main`; its gate accepts complete checks or explicit reuse of a prior successful check of unchanged relevant inputs.

### Stage and accept a version

1. Open a PR for the SDK version change against its source branch and require `SDK Gate` to pass before merging the reviewed PR. Choose an unpublished version from the release line above; do not reuse a version already present on npm or in staging. Complete the one-time npm setup. Before starting a new candidate, check npm **Staged Packages** and finish or resolve any pending candidate for this package.
2. Select `Stage SDK on npm` on `main`, choose `operation=stage` and `release_line=stable` for V2 stable (`beta` for a prerelease), and enter the package version and full current SHA of `main`. Keep the run ID, original build attempt, source SHA, workflow SHA, and artifact name. Verify the tarball checksum and inspect its contents before approval.
3. Test three combinations in a real browser against the existing Zcash contract: the candidate SDK tarball with the accepted V1 Mainnet and Testnet ZIPs, the candidate SDK tarball with the accepted V2 candidate ZIP, and the existing published SDK with that V2 candidate ZIP. Record SHA-256 hashes for both SDK packages and every extension ZIP used. The CI consumer check does not establish browser or extension behavior.
4. Open npm **Staged Packages** from the account page in the run summary, find the reported Stage ID, confirm the candidate's target dist-tag, and approve with the authorized npm account and its two-factor authentication. Run the verification command from the candidate's build or staging summary; it binds `operation=verify` to the original `candidate_run_id` and `candidate_run_attempt`. The same fields can be entered manually when dispatching the workflow from `main`; verification restores the release line and target tag from the original candidate. It compares the published package and provenance with the accepted artifact, installs the registry version as a consumer, and runs `npm audit signatures`. Stable verification requires `latest` to point to the candidate. Beta verification requires `beta` to point to the candidate and `latest` to remain a stable version; a newer stable release does not invalidate the Beta. Check that verification succeeds before announcing the version.

Only the staging job has OIDC permission. The verification operation has read-only repository permissions and cannot approve or publish on npm. OIDC cannot query staged packages, so an upload timeout, command failure, or invalid receipt leaves the staging result unconfirmed. Check npm before retrying:

| Confirmed state                         | Recovery                                                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No staged or published version exists   | Use **Re-run failed jobs** while the original build artifact remains available; this preserves the original bytes and build attempt.                                        |
| The version is staged                   | Compare the package, version, target dist-tag, and downloaded tarball checksum with the accepted artifact. If they match, finish acceptance and approve the existing stage. |
| The version is published                | Run verification against the original candidate, including when its staging workflow failed.                                                                                |
| The state is unknown or contents differ | Stop and investigate before uploading or approving.                                                                                                                         |

Fix artifact or registry preflight failures before rerunning the affected job. An expired original artifact blocks standard verification; repacking cannot recover the accepted candidate. After a deliberate new build, use its new artifact and build attempt and repeat acceptance. Existing or conflicting npm versions, a newer target dist-tag, mismatched source or run metadata, and missing provenance stop the workflow. A verification failure reports whether the version was confirmed published, confirmed absent from the registry, or its publication state remains unknown; only the completed verification establishes release acceptance.

The SDK example in `packages/sdk/example/` is verified on pull requests and deployed by the existing GitHub Pages job after successful `main` checks. SDK npm publication is independent of extension releases.

## Website and Signup Worker

The website at `https://www.zknoir.com/` keeps its existing Cloudflare Pages Git integration. It builds and publishes the independent `/frost` page with the rest of the website. The [Website Signup Worker workflow](../.github/workflows/web-vote.yml) verifies `packages/web-vote/` and its website client; it does not deploy. Homepage traffic continues to use Pages; signup and feedback API routing is defined in the [Worker configuration](../packages/web-vote/wrangler.json).

### Signup Email Configuration

In Cloudflare **Workers & Pages → noir-web-vote → Settings → Variables and Secrets**, configure these runtime **Secrets** before production deployment:

| Secret               | Value                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `SMTP_USER`          | The Google account used for SMTP authentication; use the primary account if the sender is an alias |
| `SMTP_APP_PASSWORD`  | The account's 16-character Google App Password; grouping spaces are removed                        |
| `SIGNUP_MAIL_CONFIG` | A JSON object in the format below                                                                  |

The sender is fixed to `support@zknoir.com`; it must be the authenticated mailbox or its verified Gmail send-as alias. The transport uses certificate-verified TLS on port 465. Keep these values in Worker Secrets, outside Actions secrets, Wrangler `vars`, source files, and frontend builds. Production declares them required; the local environment disables sending.

```json
{
  "subject": "You're on the list — NoirWallet FROST",
  "preheader": "Thanks for your interest in FROST.",
  "title": "Two devices. One secure vault.",
  "paragraphs": ["Thanks for signing up for updates on our planned FROST vault."],
  "button": { "text": "Explore FROST", "url": "https://www.zknoir.com/frost" }
}
```

`subject`, `title`, and a nonempty `paragraphs` array are required; `preheader` and `button` are optional. Body values are plain text escaped by the HTML template; buttons require an HTTPS URL without credentials. Emails include HTML and a plain-text alternative. Pending jobs use the configuration in effect when processed.

After deploying, check readiness, then submit an email you control that has not already registered and inspect its inbox. Readiness and dry runs do not verify Gmail credentials, sender alias authorization, or inbox delivery. Local development disables sending and does not load SMTP secrets.

For delivery recovery, inspect the private `signup_mail` table using **Durable Objects → noir-web-vote/FrostVotes → Data Studio**, object name `frost-early-signup-v1`:

```sql
SELECT id, status, attempts, error_code, error_stage, smtp_code, error_name
FROM signup_mail
ORDER BY updated_at DESC
LIMIT 20;
```

`pending` awaits an alarm, `sending` is in flight, and `sent` means SMTP acceptance, not confirmed inbox delivery. `failed` marks a permanent rejection or exhausted retries. `unknown` marks ambiguous acceptance or an interrupted send; investigate before any resend. Invalid mail configuration leaves jobs pending and schedules another configuration check after at least five minutes, without consuming a send attempt. Do not reset signup records to resend mail. Existing signups are not backfilled, and historical votes remain untouched.

Failure logs contain only bounded diagnostic fields and the outcome, never recipient addresses, credentials, exception messages, or raw SMTP responses. `EAUTH` with SMTP code `535` identifies an authentication rejection; verify the actual Google login account and App Password. `ESOCKET`, `ETLS`, or `ETIMEDOUT` at `CONNECT` identifies connection or TLS setup failure. `WORKER_INTERRUPTED` records a restarted in-flight job. Correct configuration failures without deleting saved signups or mail history. The signup client lives in `packages/web/src/pages/FrostVotePage.tsx`.

### Feedback Letters

The feedback page at `https://www.zknoir.com/feedback` sends its letters to the same Worker, under `/api/feedback`:

- `POST /api/feedback` stores a letter while a round is open, in the `FeedbackLetters` Durable Object (object name `feedback-letters-v1`, created by migration `v2`). It answers with the round only, never with how many letters there are.
- `GET /api/feedback/config` tells the page whether Cloudflare Turnstile is on.
- `GET /api/feedback/export` returns every letter as CSV, or JSON with `format=json`, and one round with `round=1`. `round=0` gives the test letters from branch previews. It needs a bearer token.

The round dates are Wrangler `vars`: `FEEDBACK_FIRST_ROUND_START`, `FEEDBACK_ROUND_DAYS` and `FEEDBACK_ROUND_COUNT`. They must match `packages/web/src/home/feedbackProgram.ts`, and the website tests check that they do.

Branch previews (`https://*.noir-wallet.pages.dev`) have no `/api` of their own, so their letter form calls the live endpoint. The Worker accepts them through the `FEEDBACK_PREVIEW_SUFFIX` var, which is `.noir-wallet.pages.dev`; set it to `""` to refuse previews. A letter sent from a preview is a test letter. The form takes it at any time, even before Round 1 opens, and the Worker keeps it in round 0, apart from the real rounds. Slack posts it as a "Test letter", and only an export with `round=0` or with no round includes it. Rate limits still apply. Judge each round with its own number, such as `round=1`; test letters are never judged.

In **Workers & Pages → noir-web-vote → Settings → Variables and Secrets**, configure these runtime **Secrets**:

| Secret                  | Value                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FEEDBACK_EXPORT_TOKEN` | The export's bearer token, at least 32 characters, for example from `openssl rand -hex 32`. Without it there is no export                                                        |
| `SLACK_WEBHOOK_URL`     | Optional. A Slack incoming webhook for the team channel, where each new letter is posted. Only `https://hooks.slack.com/` addresses are used                                     |
| `TURNSTILE_SECRET`      | The secret key of the Turnstile widget whose site key is the `TURNSTILE_SITE_KEY` var in `wrangler.json`. The widget lists `zknoir.com` and `noir-wallet.pages.dev` as hostnames |

They can also be set from `packages/web-vote` with `pnpm exec wrangler secret put <NAME> --env=""`, which asks for the value. Keep them in Worker Secrets only, like the signup secrets. Anyone with the Slack webhook URL can post to the channel.

A Slack post gives the round (or says it is a test letter), the letter's number, the writer's persona, the whole letter and its enclosed link, and says whether the writer left a contact. The reward address and the contact itself never go to Slack. After 20 posts in an hour, one note says the rest are in the export. Posts go out after the writer gets their answer, and a Slack failure never fails a letter.

To read the letters, download the export:

```bash
curl -H "Authorization: Bearer $FEEDBACK_EXPORT_TOKEN" \
  "https://www.zknoir.com/api/feedback/export?round=1" -o letters-round-1.csv
```

In the CSV, cells that start like a spreadsheet formula get a leading apostrophe. Alternatively, query **Durable Objects → noir-web-vote/FeedbackLetters → Data Studio**, object name `feedback-letters-v1`:

```sql
SELECT round, number, created_at, persona, letter, link, address, contact, sender
FROM feedback_letters
ORDER BY created_at DESC
LIMIT 50;
```

`contact` is `X-name`, `TG-name` or an email address: the form asks for that format, and puts profile links and small slips such as `x: @name` into it. `sender` is a salted hash of the sender's IP address (for IPv6, of its /64 network), so one value on letters with different reward addresses points to one person. The IP address itself is not stored. Publish each round's public review by adding it to `REVIEWS` in `packages/web/src/home/feedbackProgram.ts`. The letter client lives in `packages/web/src/home/FeedbackRewards.tsx` and `packages/web/src/lib/feedback-letter.ts`.

Merge the website change first, then deploy the Worker from `main` as described below. The site's footer always links to the page. While a round is open, so does an envelope in the bottom-left corner of the other pages (`FeedbackEntry.tsx`); it follows the round dates and goes away by itself after the last round. So do both on the same day when a change needs both, then run the feedback check below.

### Deployment and Recovery

Relevant pushes to `main`, pull requests, and manual workflow runs verify the Worker and test and build the signup client. GitHub Actions does not require Cloudflare deployment credentials.

Deploy manually from the reviewed `main` checkout using local Cloudflare authentication:

```bash
pnpm --filter @noir-wallet/web-vote run deploy
```

Keep `run`: `pnpm deploy` is a pnpm command of its own, so without `run` pnpm does not reach the package's script. If your Cloudflare login can see more than one account, choose the one with the zknoir.com zone. You can do this when Wrangler asks, or up front with `CLOUDFLARE_ACCOUNT_ID=<its account ID>` before the command. The account ID is in the dashboard address of the zknoir.com zone. The same applies to `wrangler secret put`.

Cloudflare Git integration can handle deployments once configured. The website's existing Pages deployment remains independent of the signup Worker.

Deployment uses the committed Wrangler configuration, including runtime caching and the existing Durable Object binding and migration. Signups use a separate named instance from historical votes; neither stored dataset is reset, and local test data is not uploaded. Feedback letters use their own Durable Object class, which migration `v2` creates on the first deployment that includes it.

After deployment, check `GET https://www.zknoir.com/api/frost-signups` for HTTP 200 and `{ "status": "ok" }`, then verify email delivery as described above. For feedback letters, check `GET https://www.zknoir.com/api/feedback/config` for HTTP 200 and the Turnstile site key. Then send a test letter from a branch preview, in a normal browser because of Turnstile; it works at any time: it should reach the Slack channel as a "Test letter" and the `round=0` export. Once a round is open, a short letter from the live page also checks the live site; note its number so it is skipped when judging. If credential or route setup fails, correct the relevant Cloudflare authentication or DNS configuration before retrying. Do not remove the Durable Object or reset stored data to recover a failed deployment. For a code regression, revert the affected change on `main` and deploy the corrected revision. No production deployment is verified merely by a local dry run.

## BN254 Monitor Data Worker

`packages/privacy-data` is the `noir-privacy-data` Worker. It serves the figures for `https://www.zknoir.com/BN254Monitor` from its workers.dev address (`https://noir-privacy-data.aidai524.workers.dev/api/privacy`, open CORS) and runs every five minutes:

- prices every run;
- DefiLlama TVL, ZecStats and Noir's RPC registry (the Quantum-Safe ZEC flags) every fifteen minutes;
- the BN254 protocols' flows every hour.

While the Worker does not answer, the page shows the snapshot saved with the site (`pnpm --filter @noir-wallet/web privacy:snapshot`).

Set these runtime secrets in the Worker's **Settings → Variables and Secrets**, or from `packages/privacy-data` with `pnpm exec wrangler secret put <NAME>`:

| Secret              | Value                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `COINGECKO_API_KEY` | A CoinGecko Demo API key. CoinGecko answers 429 to Workers without one: prices go missing and the monitor's total comes out far too low |

Deploy from the reviewed checkout with the Cloudflare account that owns the Worker:

```bash
CLOUDFLARE_ACCOUNT_ID=<account ID> pnpm --filter @noir-wallet/privacy-data run deploy
```

Then check that `/api/privacy` answers JSON with recent `fetchedAt` times for `coingecko`, `defillama`, `zecstats` and `bonsai`.

### Quantum Tracker

The quantum tracker at `https://www.zknoir.com/PQAI` covers the chains in Noir, those coming to it, the other chains users can choose in Swap (`pq-notes.ts`) and chains Noir does not offer (`pq-others.ts`), all in `packages/web/src/home/privacy`. `packages/web/tests/pq.test.mjs` fails when the extension adds a chain the page does not list. Statuses, texts and dates are written by hand. Nothing publishes a change to them without a review.

`pnpm --filter @noir-wallet/web privacy:pq-check` lists the dates that have come due and the chains not checked for over 14 days. With `--sources` it also opens every source and lists those whose words on quantum safety changed, and those a script cannot read, such as posts on X. Set `GITHUB_TOKEN` for GitHub's higher rate limit.

| When                             | What to do                                                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every day                        | Run `privacy:pq-check` and update the chains whose dates have come due.                                                                                                 |
| Every week, and before a release | Run it with `--sources`. Read the changed sources and those it cannot read. Run `privacy:pq-values`, which refreshes the sizes the list shows and orders the chains by. |
| Every month                      | Search for news on every chain, most of all those with no public plan. A new announcement is often on a page that is not among the sources yet.                         |

The share of bitcoin whose public keys are visible comes from Project Eleven's list, which changes every Monday. Update the figure and its date in `pq-notes.ts` with it.

For each chain read:

1. Compare its sources with its `status`, `address`, texts and dates, and with `PQ_UPCOMING`. `address` is what the project plans for an address when its owner takes a quantum-safe key; use `stays` only where that works today. The list of all chains takes the next step from `step` in `pq-others.ts`, and for Noir's chains from their timeline: the step marked `main`, or the first still ahead. The comment on `PqStatus` in `pq-status.ts` says what puts a chain at each status; readers see it as No public plan, Research, Proposed, Testing or Live option. `hint` is what a Noir chain’s row adds to its status, such as `Q1 2027 target`, and `noir` is what the panel says about Noir’s own support. A card in `pq-others.ts` whose text has a date ahead needs a `recheck` day.
2. Use only the project's own announcements, specs, code and releases. Do not copy another tracker's ratings.
3. Run `privacy:pq-check --checked <ids>`, or `--checked unchanged` for every chain whose sources were read and did not change. It sets the day the page shows for each chain (`pq-checked.ts`) and saves the new reading (`scripts/pq-sources.json`). Do this only for chains that were really checked: after 14 days without one, the page says that a chain may be out of date.

A new chain also needs an entry in `pq-checked.ts` and `scripts/pq-values.mjs`.

## History Proxy Deployment

The History proxy at `https://history-proxy.zknoir.com` is maintained and deployed separately from this repository. Extension builds use the public origin only. Keep provider credentials out of the extension and its build environment.

When changing the proxy origin, verify supported chains, native and token history, partial responses, and account isolation. A remote failure must retain cached history and locally initiated transactions.

The website Beta guide pins an existing published ZIP in `packages/web/src/lib/v2-beta-release.ts`. Advance that link only after verifying the new Release download; a source merge alone does not make a Beta available.
