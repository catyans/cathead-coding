# Changelog

All notable changes to this project will be documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-08-14

### Added

- Long-lived Host ApiProxy session controller with live assistant, tool, queue, goal, approval, and question events.
- Busy-time prompt queue, next-tool-boundary steering, turn cancellation, and continuous interactive input.
- Exact and latest-workspace session resume backed by durable projection caches.
- Bounded autonomous goals in 16-round or 30-minute tranches.
- Stable JSONL streaming output for automation.

### Changed

- Interactive invocation now requires a TTY instead of silently falling back to one-shot mode.
- The terminal viewport is row-budgeted so long histories cannot overwrite controls.
- Coding autonomy is limited to explicit repository tasks; conversational requests answer and stop.

### Fixed

- Paste or IME input arriving in the same terminal chunk as Enter now submits immediately.
- Tool results now replace the matching running activity instead of remaining stuck.
- Graceful runtime shutdown no longer leaves bridge subprocesses behind.

## [0.1.0] - 2026-08-14

### Added

- Cat-themed interactive multi-turn terminal interface.
- Headless `cathead run` command and environment doctor.
- DeepSeek Harness JSON-RPC runtime integration.
- Gemini provider composition with workspace-write sandboxing.
- Durable sessions, filesystem tools, Bash, Skills, and workspace instructions.
