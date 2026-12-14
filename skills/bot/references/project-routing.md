# Submit a route

Use the routing tool supplied by the host. The input provides the current request, the numbered candidates, and any open previous request. Submit one decision for this turn. Use the live schema and the current candidates.

For an ordinary personal request addressed to another local partner, choose `default`. The main conversation sends it to the recipient's inbox. The recipient decides whether to run independent work. Follow explicit work mode and team rules when applicable.

Correct rejected arguments within this turn. After an uncertain outcome, look up the original request ID. An accepted candidate ends your routing task. The host applies it after the turn, using the original user request and current authorization.

```sh
botcli routing decisions submit --action default --request-id current-route-01
botcli receipts get --operation routing.decisions.submit --request-id current-route-01
```
