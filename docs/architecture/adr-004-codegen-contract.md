# ADR 004: Code generation contract

## Decision

The generator accepts a normalized catalog plus a manifest. It produces five deterministic files with a generated banner. Existing files without the banner are refused unless the caller explicitly forces an overwrite. A `--check` run reports drift without writing. The CLI accepts credentials only from environment variables.

## Consequences

Generated files can be regenerated safely in CI. Hand edits are detected, and secrets do not appear in process arguments. The generator requires a normalized catalog rather than trying to infer every 4D metadata shape; catalog discovery itself belongs to core.
