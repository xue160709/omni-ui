# Release

OmniUI is currently alpha. The package version is `0.4.0`. See the [changelog](../CHANGELOG.md) for changes to behavior and integration.

Package versions and protocol versions are separate. A package can ship `0.x` releases while `@xue160709/omni-ui-core/protocol` exposes protocol serialization version `1.0` for ResolutionBundle, CommandEnvelope, and DispatchResult envelopes.

## Upgrading from 0.3.x

- Install Core and React together with the command below. Replace imports from the retired component registry with application-owned components and the React SDK. See the [0.4.0 changelog](../CHANGELOG.md) for the removed package.
- Refresh the [OmniUI Skill](../skills/omniui/SKILL.md) separately. Regenerate the public directory and local index together. Follow [discovery links](../skills/omniui/references/discovery.md) from the root and verify the complete directory before deployment.
- For speech navigation, maintain one [reviewed vocabulary](../skills/omniui/references/vocabulary.md). Keep private recordings and transcripts outside the published directory. Recheck selection and confirmation after navigation.

## Upgrading from 0.2.x

Install the matching packages together with the command below. Discard old pending approvals.

- Medium and high risk actions now require confirmation even on the local path. Use trusted text or GUI approval for high risk tasks. Voice approval of other continuous tasks requires the originating session ID.
- For AI Bridge, list safe additional top-level schema fields in `confirmationKeys`, keyed by action ID. Render their consequences before approval. Unlisted additions block the proposal.
- Custom voice adapters should call `onSpeechStart` per utterance and isolate cancelled recognizers. Direct callers should capture `voiceRevision` at speech start or provide epoch millisecond timestamps.
- Supply the written field's `fieldVersion` on asynchronous success if undo is supported. Receipt `version` orders reports only. Use `onBatchReceipt` for per-command diagnostics.
- Bind controlled sliders to an application action. Writing ARIA attributes alone is unsupported.

## Upgrading from 0.1.0

Most existing React applications need only `npm install @xue160709/omni-ui-react@0.4.0`. Applications that already depend on both packages should update them in one install.

```sh
npm install --save-exact @xue160709/omni-ui-core@0.4.0 @xue160709/omni-ui-react@0.4.0
npm ls @xue160709/omni-ui-core @xue160709/omni-ui-react
node --input-type=module -e 'import { useAiBridge } from "@xue160709/omni-ui-react/ai-bridge"; console.log(typeof useAiBridge)'
```

- Replace temporary file dependencies and source aliases. Refresh the consumer lockfile and verify the installed versions. Import the optional hook from `@xue160709/omni-ui-react/ai-bridge`.
- Check each model-callable action. Set `modelCallable: true` only where appropriate. Keep an explicit action allowlist, local parameter schemas and server-side authorization. An empty allowlist blocks all actions.
- Declare a risk level on each model action. An explicit risk allowlist excludes actions without a classification. Otherwise AI Bridge treats those actions as medium risk and asks for approval.
- The assistant parser assigns no positive confidence to unscored JSON or XML proposals. Supply a number in the range 0–1 for policy checks. The separate AI Bridge accepts a host-validated proposal and does not score language understanding.
- Batch preflight rejects the whole request if confirmation is needed. Submit and confirm those commands individually. After best-effort dispatch, use the individual results to distinguish completed writes from failures before retrying.
- When adapting an existing resolver, keep its confidence threshold and target consistency checks before passing a proposal to the bridge. Proposal validation does not guarantee the model understood the user.
- Discard pending commands on upgrade. Bind confirmation to a specific turn and request a fresh proposal when the target or checked inputs change. Use `requestId` to reconcile a pending write before retrying.

## Module Format

Runtime packages are published as pure ESM. They expose `.js` ESM files and `.d.ts` types through package `exports`; CommonJS output is not currently shipped.

| Environment | Supported path | Notes |
| --- | --- | --- |
| Node 22+ native ESM | Yes | Use `import` and package subpaths such as `@xue160709/omni-ui-core/server`. `verify:node-esm` imports every public subpath. |
| Vite / modern bundlers | Yes | Use package exports and import `@xue160709/omni-ui-react/styles.css` separately. |
| Next.js App Router | Yes | Put `MultimodalProvider` in a client component. |
| CommonJS `require()` | No | Use dynamic `import()` or an ESM build pipeline. |
| Node versions before 22 | Not guaranteed | They may work with compatible ESM settings, but the release gate targets Node 22. |

## Release Flow

1. Align the two package versions, workspace dependencies, lockfile, installation examples and changelog. Run `npm run verify:release` before merging to `main`.
2. Open [Publish OmniUI to npm](https://github.com/xue160709/omni-ui/actions/workflows/publish.yml) on `main`. Leave the version blank for a rehearsal. Enter the exact stable version only when ready to publish both packages.
3. The workflow verifies and uploads the tested tarballs. The publish job uses the `npm` environment and OIDC to publish Core and React in order. Each package must trust `xue160709/omni-ui`, workflow `publish.yml`, environment `npm`, with direct publishing enabled.
4. Allow up to five minutes per package for the registry index to update. If a job times out after an upload, check the public version and integrity before rerunning failed jobs. The workflow skips identical published versions and stops on a mismatch.
5. Verify `latest`, install from npm in a fresh project, run `npm audit signatures` and check the provenance against the release commit. Record the results in the release notes.

## Verification

Run from the repository root:

```bash
npm install
npm run verify:release
```

`verify:release` covers:

- Type checking
- Unit tests
- Runtime and demo builds
- `examples/react-vite-minimal` typecheck and build
- Native Node ESM imports for public package subpaths
- Isolated installation of both tarballs, ESM imports and strict TypeScript checks for a Bridge consumer under Bundler, NodeNext and Node16 resolution
- Public API review against `docs/reference/public-api.md`

- Nine local interface cases, including a real Chrome session and a child process. Set `CHROME_PATH` to a Chrome executable outside the default macOS or Ubuntu install location.

Focused commands:

```bash
npm run verify
npm run verify:interface
npm run verify:examples
npm run verify:package-consumer
```

## Pre-release Checklist

- [ ] Package versions are aligned.
- [ ] CHANGELOG reflects the release.
- [ ] README installation command is correct for the release state.
- [ ] Quick Start works from a clean project.
- [ ] `npm run verify:release` passes.
- [ ] GitHub Actions pass.
- [ ] npm package contents are inspected.
- [ ] GitHub Release notes are prepared.
- [ ] Breaking changes have migration notes.
- [ ] CSS import strategy is documented.
- [ ] Model key and snapshot privacy guidance is linked.

## Release Notes

Every release should record:

- npm package versions
- GitHub Release URL
- changelog summary
- breaking changes
- migration notes
- compatibility matrix
- known issues
- example version or commit
