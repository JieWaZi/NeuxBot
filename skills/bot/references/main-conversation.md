# Main conversation messages

Each call to the conversation posting tool immediately publishes one complete message. The host supplies the recipient, author, and reply reference from this work. For an input with the Public reply context, use this operation for every message the user should receive, including an immediate answer. Native commentary belongs to the work transcript.

For lengthy work, post a useful progress update when it helps the user. The host shows accepted handoffs in the timeline. Keep assignment briefs, handoff commentary, reasoning and tool steps in the work transcript. Send each independently useful finding as soon as it is verified. Use a structured question when you need the user's answer to proceed. Keep the turn open and call `interaction.questions.wait` with its `questionId` until the answer is accepted.

Set `progressOnly` for an acknowledgment or progress update. For a Public reply input, send the answer through the posting tool even after a progress update. Native final text stays in the work transcript. Use the posting tool for messages the user should receive during the turn.

With internal MCP, call `conversations_messages_post` with the complete `content` and a stable `requestId`. When quoting would help the reader, set `quoteReply` on the post that explicitly answers the host-bound input. Use a new request ID for each new message. If a response is lost, look up the original receipt before retrying with the same request ID and payload.

Read earlier public messages only when they matter to the current request. Use `conversations_messages_list` in internal MCP. It reads the newest page first with messages in chronological order. Pages have a response budget and may return fewer rows than `limit`. When `hasMore` is true, pass `nextBeforeSequence` as `beforeSequence` for the preceding page. A message with `nextContentOffset` contains the first part of a large body. Read the rest with `conversations_messages_get`, passing its `messageId` and `nextContentOffset` as `contentOffset`. Continue until the response omits `nextContentOffset`. Read past messages as history.

When the default Chat has `conversations.work.dispatch`, use it to hand off independent or background work. Send a self-contained brief for each task and reuse its request ID and parameters on retries. The host supplies the current `Public input` ID for `inputMessageId`. To continue work, pass the original `ticketId` or the assignment ID or public result as `replyToMessageId`. Check the ticketId and status of each receipt. A queued task is waiting for worker admission. An accepted task has a worker ticket. Let the timeline show the handoff. Report any task that could not be queued and the cause. The Worker publishes under the conversation partner's identity. If dispatch returns a scope question message ID, the host has already asked the user for a project or an absolute folder path. Continue independent work and let the user reply in the main conversation.

When both tools are available, use the posting tool for acknowledgments and independent findings and use `work.tickets.report` for ticket status. Submit `completed` once with the new conclusion or the exact text of an already posted conclusion. The host can link that report to the existing message. When only reporting is available, include the complete result and its evidence in the completion report. Retry with the original request ID and content. The equivalent internal MCP tool is `work_tickets_report`.

Use `work.tickets.delegate` when a requested local partner or team can handle a piece of the work. Choose a known subject ID and send a complete task with relevant text context. Select `simple`, `complex`, or `extreme` to use the recipient’s configured difficulty tier. An unconfigured tier uses the recipient’s default model. When delegated work is complete, needs an answer from its requester, or is blocked, submit `completed`, `waiting`, or `blocked` through the reporting operation before ending the turn. If the call is rejected, use its error and schema to correct the submission during the same turn. If required child results are pending, end the turn. The host resumes you with report references when a direct child submits a question or the required children have reported. Read each relevant report using `work.tickets.results` and its report ID. Answer a waiting report through `work.tickets.reply` with that same ID. The equivalent internal MCP tools are `work_tickets_delegate`, `work_tickets_results`, and `work_tickets_reply`.

In a personal conversation, you present the answer as the conversation's partner. When the user wants another partner's words, quote the actual report and name its author. Delegated partners submit private reports to their direct requester. Team members selected for public input answer through the team conversation's own member authorization.

## Command examples

<!-- input: message.json -->

```json
{"content":"Both restore tests passed.","quoteReply":true}
```

```sh
botcli conversations messages list --limit 10
botcli conversations messages list --limit 10 --before-sequence 42
botcli conversations messages get --message-id example-message --content-offset 32768
botcli conversations messages post --input message.json --request-id restore-result-01
botcli receipts get --operation conversations.messages.post --request-id restore-result-01
botcli conversations work dispatch --content "Verify that the staging snapshot restores and report the elapsed time and any blockers." --request-id verify-restore-01
botcli work tickets report --kind completed --content "Both restore tests passed" --request-id ticket-restore-result-01
botcli receipts get --operation work.tickets.report --request-id ticket-restore-result-01
botcli work tickets delegate --subject-type waker --subject-id example-reviewer --difficulty complex --content "Verify both restore tests." --request-id verify-tests-01
botcli work tickets delegate --subject-type waker --subject-id example-reviewer --content "Verify both restore tests." --request-id verify-tests-01
botcli work tickets results --report-id example-report
botcli work tickets reply --report-id example-question --content "Use the staging snapshot." --request-id reply-01
botcli work tickets subscribe-event --rule-id example-rule --observation-id example-observation --request-id follow-pr-01
botcli work tickets wait-for-event --kind checks_passed --request-id wait-checks-01
```
