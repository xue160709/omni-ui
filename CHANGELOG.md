# Changelog

## 0.2.1

- Publish Core, React and shadcn from the same verified GitHub Actions build using npm Trusted Publishing. The SDK runtime and public API are unchanged from 0.2.0.
- React depends on Core 0.2.1. The shadcn registry expects React SDK `^0.2.1`.

## 0.2.0

- Add the optional [React AI Bridge](docs/reference/public-api.md#xue160709omni-ui-reactai-bridge) and [Todo example](examples/react-ai-bridge/).

### Added

- Todo supports undo and redo for additions, deletions and clearing completed items, plus opt-in local MLX inference and SenseVoice transcription via `npm run dev:local`.

- Optional task sessions, operation tracking, interruption, field-level undo/redo and resumable drafts. The [Todo example](docs/guides/continuous-interaction.zh-CN.md) includes offline Chinese follow-ups and version checks.

- [Fusion audit and reproducible synthetic scenarios](docs/multimodal-fusion-audit.zh-CN.md) for timing, reference resolution, confidence and ambiguity.
- Web Speech `onEnd` notification when no restart remains.

- Consumer-first README with alpha status, package responsibilities, and a five-minute local command path.
- `docs/getting-started/` Quick Start entry points.
- Standalone React Vite minimal example as the primary documentation reference.
- Troubleshooting, DevTools, security, and release-process documentation entry points.
- `verify:release` script and GitHub Actions CI workflow for release-oriented validation.

### Changed

- Model-generated domain commands require explicit `modelCallable: true`. An empty model action allowlist permits no actions.
- Confirmation applies to the captured command. Use `confirmTurn(turnId)` instead of approving by action id. The default 30-second deadline starts at command creation.
- Low reported ASR or model confidence and unresolved competing targets now require clarification before execution.

- Clarified that most React apps install `@xue160709/omni-ui-react` only.
- Clarified that `@xue160709/omni-ui-shadcn` is optional and not required for runtime integration.
- Clarified package version, protocol version, and pre-release status.
- Switched `@xue160709/omni-ui-react` styles to an explicit CSS import strategy.
- Kept package-consumer validation on package exports and tarball contents.

### Fixed

- Kept DevTools and command input changes out of business snapshots. New final input retires an earlier confirmation, and committing an IME candidate no longer submits a command.
- Aligned delayed voice results to speech timing, deduplicated repeated evidence from one activation and isolated cancelled sessions.
- Corrected Chinese ordinals, negative instructions, incomplete status requests and target selection after list or page changes.
- Revalidated live targets after asynchronous checks and tightened batch validation, structured model replies and redaction of outbound UI data.

- Removed docs-app naming drift from contributor-facing instructions.
- Moved the main tutorial out of `packages/` and linked the new Quick Start paths.
- Aligned README, package READMEs, examples, and CSS import documentation.
