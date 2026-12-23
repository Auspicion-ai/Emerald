# Generated — tokens and log schema (do not edit)

Source: `strata/canonical/tokens.json`.

## Retired tokens

| Token | Reason |
| --- | --- |
| `save-direct` | a direct filesystem save bypasses the Gnosis code graph and is forbidden |
| `file-on-disk-authority` | the on-disk source file is an import/export view, never the authoritative store |
| `editor-html-authority` | hand-authored editor HTML or textarea contents are not authoritative graph data |
| `raw-host-path-log` | raw host paths must not be logged or returned to clients |

## Forbidden log keys

- `authorization`
- `bearer`
- `token`
- `cookie`
- `secret`
- `capability`
- `password`
- `passphrase`
- `stack`
- `stackTrace`
- `sourceText`
- `requestBody`
- `hostPath`

## Required log fields

- `level`
- `subsystem`
- `event`
- `operation`
- `correlationId`
- `at`
