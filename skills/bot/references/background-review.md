# Background review

Read the evidence and the enabled fields supplied for this private task. Submit memory decisions and a possible skill suggestion through `review.decisions.submit`. Use the supplied evidence references, an empty list for unchanged memory, and `null` when no skill is proposed. Supply only enabled fields.

When the host asks for a skill draft, use `review.drafts.submit`. Supply the requested Markdown for creation or exact edits for a revision. Correct a rejected argument in the current turn. For an uncertain response, query the original receipt before retrying. A receipt confirms the candidate. Core applies its source, version, and approval checks before finalizing any change.

<!-- input: review.json -->

```json
{"operations":[],"skill":null}
```

<!-- input: draft.json -->

```json
{"markdown":"---\nname: verify-a-release\ndescription: Check the release evidence before publishing.\n---\n\nConfirm the version in the signed build manifest."}
```

```sh
botcli review decisions submit --input review.json --request-id review-01
botcli review drafts submit --input draft.json --request-id draft-01
botcli receipts get --operation review.drafts.submit --request-id draft-01
```
