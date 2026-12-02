# iCloud Mail rules API notes

These are unofficial notes on the private endpoints icloud.com uses for Mail rules, worked out from the Mail web app's own traffic and JavaScript bundle (build `2642Hotfix89`, December 2026). Apple doesn't publish or support any of this, and it can change at any time.

The userscript only uses the **read** endpoint. The write endpoint is documented here for completeness and for anyone building a sync tool. Use it on your own account and at your own risk.

## Where things live

- The Mail app runs in a same-origin iframe: `https://www.icloud.com/applications/mail2/…`
- Rules live on the "mcc" host for your account partition: `https://pNN-mcc.icloud.com/cc/mail/v1/account/{dsid}/`
  - `pNN` varies by account (for example `p102`).
  - `{dsid}` is your numeric Apple account ID.
- Requests are authenticated with the browser's iCloud session cookies (`credentials: 'include'`). Reading and writing ordinary rules needs no extra headers.
- The app also adds `clientBuildNumber`, `clientMasteringNumber`, `clientId` and `dsid` as query parameters. The userscript copies them from a request the app has already made, by looking at Resource Timing entries for `pNN-mccgateway.icloud.com` / `pNN-mcc.icloud.com`.

## Rule shape

```json
{
  "ruleId": "02ccb220-ab12-49f8-ac4a-acb0d362c390",
  "ruleName": "Cards Against Humanity",
  "prefix": "FROM",
  "body": "cardsagainsthumanity.com",
  "action": "MOVE",
  "target": "Marketing",
  "ruleSequence": 2590000
}
```

| Field | Notes |
|---|---|
| `ruleId` | UUID assigned by the server. |
| `ruleName` | Optional. It may be missing or `""`; treat both as "no name". |
| `prefix` | Condition: `FROM`, `TO`, `CC`, `RECP` (To or Cc), `SUBJ`, `LIST` (List-Id). |
| `body` | Case-insensitive "contains" match. It can be a full address, a domain, or any fragment. |
| `action` | `MOVE`, `MVRD` (move + mark read), `READ`, `TRSH`, `THRD` (trash + mark read), `FRWD`, `FDRD` (forward + mark read). |
| `target` | Folder path for move actions, using `/` for nesting (`Marketing/Causes`); address for forward actions. The web UI also shows `MOVE` to the Trash folder's path as "Move to Trash". |
| `ruleSequence` | Sort key. Lower runs first. |

**Evaluation:** rules run in ascending `ruleSequence`, and **only the first matching rule applies** to a message (the Rules pane says so). Apple's documentation says there's a limit of 500 rules and that changes can take up to 15 minutes to apply to incoming mail.

**Ordering:** the web app spaces `ruleSequence` values 10,000 apart. A new rule goes at the end (last + 10,000). Dragging a rule gives it the midpoint between its new neighbours. When there's no gap left, the app renumbers every rule as `(index + 1) × 10000`.

## Read

```
GET /cc/mail/v1/account/{dsid}/rules/?clientBuildNumber=…&clientMasteringNumber=…&clientId=…&dsid=…
```

```json
{ "dsId": "…", "mailRules": [ { …rule… }, … ] }
```

The array is **not** sorted, so sort it by `ruleSequence` yourself. The same list is also included in `GET …/preference/web/all` (the `rules` key), which the app loads at startup.

## Write (batch)

```
POST /cc/mail/v1/account/{dsid}/rules/batch?…
Content-Type: application/json

{ "data": [ { "operation": "CREATE" | "UPDATE" | "DELETE", "data": { … } }, … ] }
```

- **CREATE:** a rule without `ruleId`. The response returns the stored rule with its new `ruleId`.
- **UPDATE:** the full rule, including `ruleId`. Changing `ruleSequence` reorders it.
- **DELETE:** `{ "ruleId": "…" }`.

The response gives one result per operation:

```json
{ "data": [ { "status": "SUCCESS", "data": { …rule… } } ] }
```

Things observed during testing:

- **Batches are not atomic.** In a real 19-operation batch (9 `UPDATE`s, 10 `DELETE`s), every `DELETE` succeeded, but 8 of the 9 `UPDATE`s came back `FAILURE` / `INTERNAL_SERVER_ERROR` with the same timestamp. The HTTP status was still `200`. Sending the same 8 `UPDATE`s one per request succeeded first time. For a sync tool, this means:
  - Check the `status` of every result, not the HTTP status.
  - Apply changes that add coverage (`CREATE`/`UPDATE`) **before** `DELETE`s that remove it, so a partial failure never leaves senders without a rule.
  - Send `UPDATE`s one at a time (or in small batches), and retry on `INTERNAL_SERVER_ERROR`.
  - Re-read the list afterwards and compare it to the expected state.
- **The server does not check that target folders exist.** An `UPDATE` with `target: "NoSuchFolder/zzTest"` succeeded. A sync tool must check folder paths itself.
- Forward rules (`FRWD`/`FDRD`) to a new address may need an extra verification step. The app sends `x-apple-jwt-token` and `alternate-dsid` headers in that case. This wasn't tested.

## Other rule-like endpoints (not used)

The bundle also contains a newer `unified/rule` API (`GET/POST/PUT …/unified/rule`, `…/unified/rule/upsert`, `…/unified/rule/updelete`, `DELETE …/unified/rule/{id}`). It belongs to the Cleanup / Block / Automation features: tags `AUTOMATION`, `RE_CATEGORIZE`, `BLOCK`, AND-ed `predicate.conditions`, and actions such as `ARCHIVE` and `RE_CATEGORIZE`. These are separate from the classic rules in the Rules pane.
