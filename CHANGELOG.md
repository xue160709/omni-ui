# Changelog

## 0.4.0 · 2026-12-26

[Migration from 0.3.x](docs/release.md#upgrading-from-03x) · Protocol 1.0

- Generate a browsable public interface tree and a local voice index from one definition. Verify both projections and audit coverage per target.
- Support one reviewed navigation vocabulary for speech recognition errors. Keep selection and confirmation bound to the current target.
- Bound AI Bridge context and tighten checks for stale targets, timeouts and action results.
- Remove the shadcn package from the release. React pins Core 0.4.0.

## 0.3.0 · 2026-12-22

[Migration from 0.2.x](docs/release.md#upgrading-from-02x) · Protocol 1.0

- Reject late focus events and stale or duplicate voice commands after cancellation, navigation and list reordering.
- Require confirmation for medium and high risk actions across dispatch paths. Check normalized parameters and recheck policy after asynchronous authorization.
- Reconcile executor responses with server receipts. Require a matching field version for undo after asynchronous settlement.
- Report per-item batch outcomes after interruption without replaying feedback on another page. Recover valid drafts and recently settled operations after reload.
- Keep playback controls separate from cancellation and reject unsupported writes to ARIA-only sliders.
- Ship Core, React and shadcn together. React pins Core 0.3.0 and shadcn expects the React SDK `^0.3.0`.

## 0.2.1 · 2026-12-18

- Publish Core, React and shadcn from the same verified GitHub Actions build using npm Trusted Publishing. The SDK runtime and public API are unchanged from 0.2.0.
- React depends on Core 0.2.1. The shadcn registry expects React SDK `^0.2.1`.

## 0.2.0 · 2026-12-18

[Migration from 0.1.0](docs/release.md#upgrading-from-010) · Protocol 1.0

### Added

- [OmniUI Skill](skills/omniui/SKILL.md) for integrating existing React pages, with a project discovery link and a [repository map](docs/README.md).
- Turn diagrams in both READMEs, a [proposal lifecycle](docs/guides/ai-bridge.zh-CN.md#提议状态机) for AI Bridge, and tests against the runtime transition table.
- Optional React `/ai-bridge` entry for host-managed assistants, with scoped interaction context, one-shot proposals, trusted confirmation and [a local Todo example](examples/react-ai-bridge/).
- Todo supports undo and redo for additions, deletions and clearing completed items, plus opt-in local MLX inference and SenseVoice transcription via `npm run dev:local`.
- Optional task sessions, operation tracking, interruption, field-level undo/redo and resumable drafts. The [Todo example](docs/guides/continuous-interaction.zh-CN.md) includes offline Chinese follow-ups and version checks.
- [Fusion audit and reproducible synthetic scenarios](docs/audits/multimodal-fusion-audit.zh-CN.md) for timing, reference resolution, confidence and ambiguity.
- Web Speech `onEnd` notification when no restart remains.

### Changed

- Model-generated domain commands require explicit `modelCallable: true`. An empty model action allowlist permits no actions.
- The assistant no longer invents a confidence score for unscored proposals. AI Bridge asks for confirmation when an action has no risk level. An explicit risk allowlist excludes unclassified actions.
- A partial assistant policy retains the default confidence threshold and the confirmation requirement for medium and high risk actions. Only registered model-callable actions can be requested by the model.
- A batch that needs confirmation stops before any writes. Submit those actions individually and bind each approval to its own command.
- Confirmation applies to the captured command. Use `confirmTurn(turnId)` instead of approving by action id. The default 30-second deadline starts at command creation.
- Low reported ASR or model confidence and unresolved competing targets now require clarification before execution.

### Fixed

- Recheck action availability, permissions and confirmation requirements after asynchronous authorization.
- Preserved per-item results in shared turns, repaired undo and delayed receipt handling, and passed the verified result to confirmation formatters.
- Protected nested sensitive inputs and option values. A model cannot silently substitute the focused row when a command names another target after a value.
- Added explicit ESM paths in declaration files for strict NodeNext and Node16 consumers.
- Kept DevTools and command input changes out of business snapshots. New final input retires an earlier confirmation, and committing an IME candidate no longer submits a command.
- Aligned delayed voice results to speech timing, deduplicated repeated evidence from one activation and isolated cancelled sessions.
- Corrected Chinese ordinals, negative instructions, incomplete status requests and target selection after list or page changes.
- Revalidated live targets after asynchronous checks and tightened batch validation, structured model replies and redaction of outbound UI data.

## 0.1.0 · 2026-07-04

### Added

- Consumer-first README with alpha status, package responsibilities, and a five-minute local command path.
- `docs/getting-started/` Quick Start entry points.
- Standalone React Vite minimal example as the primary documentation reference.
- Troubleshooting, DevTools, security, and release-process documentation entry points.
- `verify:release` script and GitHub Actions CI workflow for release-oriented validation.

### Changed

- Clarified that most React apps install `@xue160709/omni-ui-react` only.
- Clarified that `@xue160709/omni-ui-shadcn` is optional and not required for runtime integration.
- Clarified package version, protocol version, and pre-release status.
- Switched `@xue160709/omni-ui-react` styles to an explicit CSS import strategy.
- Kept package-consumer validation on package exports and tarball contents.

### Fixed

- Removed docs-app naming drift from contributor-facing instructions.
- Moved the main tutorial out of `packages/` and linked the new Quick Start paths.
- Aligned README, package READMEs, examples, and CSS import documentation.
