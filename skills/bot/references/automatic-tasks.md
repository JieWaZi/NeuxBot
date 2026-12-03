# Automatic tasks

Save a schedule only when the user asks for future execution. Use the current
capability schema and confirmed local timezone. Confirm necessary missing
details such as the repository or location. Rule creation does not run the
task immediately.

For a simple repeated check, schedule the current partner with a complete
instruction. For recurring checks that require a durable baseline, scripted
comparisons, or several steps, reuse or author a workflow and schedule that
workflow. Read the [workflow authoring guide](workflow-authoring.md) when
creating one. Use `workflow.definitions.create` to open a draft if needed,
and save its source before scheduling. Pass `workflow: {id, revisionId, args}`
with the saved IDs and any fixed inputs, together with the schedule. Use the
user's cadence if supplied. For a change subscription without a specified
cadence, choose a reasonable interval and confirm it in the saved task.

The workflow and its workers inherit the current authorized permission
ceiling. Prefer a check that can run under that permission. Scheduled runs of
local script actions and trusted Python can wait for approval under default
permissions. If the chosen check requires this, explain it when confirming
the schedule. The schedule is confirmed only after the rule tool returns its own
saved receipt and task link.

For change-only reporting, use `reportPolicy: "changes_only"`. Establish the
initial baseline without announcing old items when the user asks about new
changes. Scope persisted state to what is being checked.

Use the actual task ID from list or get to edit, pause or resume. Use a
separate request ID per mutation and recover a missing receipt with the
original request ID. Delete existing rules only when explicitly requested.

## Submit a run report

For a partner or team check, submit `routine.reports.submit` with outcome
`no_changes` after verifying that nothing meets the reporting condition, or
outcome `report` with the result text. Core applies a `no_changes` decision
after a successful run.

For MCP, include a stable `requestId` you choose on the first call to
`routine_reports_submit`. Use `content` only with `report`.

```json
{"requestId":"run-report-01","outcome":"no_changes"}
```

```json
{"requestId":"run-report-02","outcome":"report","content":"Release notes are available."}
```

Confirm `ok: true` before treating either outcome as submitted. For rejected
input, correct the field using the returned tool schema. If submission is
uncertain, use `receipts_get` with `operation: "routine.reports.submit"` and
the original `requestId`.

For a workflow check, return `{automaticReport:{outcome:'no_changes'}}` from
the workflow after its check confirms no change. A worker producing the
structured evidence uses `workflow.results.submit`. Preserve a failed
check as a failure.

## Command examples

<!-- input: schedule.json -->

```json
{"name":"Weekly release check","instruction":"Check the example repository for newly published releases and link to any new release notes.","schedule":{"kind":"weekly","timezone":"Asia/Shanghai","weekday":1,"hour":9,"minute":30},"reportPolicy":"changes_only"}
```

<!-- input: pause.json -->

```json
{"taskId":"example-rule","enabled":false}
```

```sh
botcli routine rules list
botcli routine rules get --task-id example-rule
botcli routine rules create --input schedule.json --request-id schedule-weekly-01
botcli routine rules update --input pause.json --request-id pause-weekly-01
botcli routine rules delete --task-id example-rule --request-id delete-weekly-01
botcli routine reports submit --outcome no_changes --request-id run-report-01
botcli routine reports submit --outcome report --content "Release notes are available." --request-id run-report-02
botcli receipts get --operation routine.reports.submit --request-id run-report-01
```
