# CLI and model discovery

Use these reads when the user asks about choices or you need to resolve a requested ID. Skip them for an already known selection, a difficulty preset or inheritance.

- `runtimes.list` (`runtimes_list` over MCP) returns enabled CLI and profile IDs. Keep the exact `runtimeId`, including for custom profiles.
- `runtimes.models.list` (`runtimes_models_list` over MCP) takes that `runtimeId`. Match the requested model by `id` or `name`. Use its exact `id` as `model` in the handoff. Pass only the fields the user requested.

Both operations accept `query` and `pageSize`. Continue with the same query and `nextCursor` as `cursor` when needed. Ask if multiple choices fit. Never silently substitute a different version.

Results describe the CLI's default account. `source` distinguishes a local snapshot, configured models and missing evidence. A cached entry cannot confirm a live login or the model actually used. Treat unavailable or signed-out results as unverified.

## Command examples

```sh
botcli runtimes list
botcli runtimes models list --runtime-id example-cli --query "Example Model" --page-size 10
```
