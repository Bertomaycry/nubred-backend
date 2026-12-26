# Project creation v2 — frontend integration guide

Hand this file to the frontend agent. It describes the **shipped** HTTP contract. Where the UI plan and the API disagree, follow this file.

Supersedes, for project creation screens only:

- `docs/api/frontend-extraction-ui.md` (v1 drafts, `payload`, `fieldMeta`, `chronology`)
- `docs/api/review.md` (short v2 note; this file is the full contract)
- `docs/api/extractions.md` (short v2 note)
- `docs/api/chat.md` is still the chatbot request/response contract. Chat writes the field value again.

Still valid:

- `docs/api/_conventions.md` — base URL, Clerk JWT, `X-Tenant-Slug`, CORS, 50 KB JSON limit, error envelope
- `docs/api/documents.md` — document bytes, presign, complete, poll `READY` (triage fields are **not** on the document JSON; see below)
- `docs/api/projects.md` — create / list / members, except `GET /projects/:id` phases (updated below)

Base: `{API}/api/projects`. Example local API: `http://localhost:8080`.

Every call: `Authorization: Bearer <Clerk JWT>`. Add `X-Tenant-Slug` when the user has more than one client. JSON posts: `Content-Type: application/json`. File bytes never go through the API; they go to the presigned URL.

**Latest (read this before the rest).** `documentType` on init-upload is now one of six kinds: `CONTRACT` (agreements and licences, signed or draft), `ANNEX_ADDENDUM`, `PROTOCOL`, `OFFICIAL_RECORD` (certificates, permits, register extracts), `CORRESPONDENCE` (email and meeting notes), or `OTHER` (plans, reports, analyses, unknown). `signed` is separate and is not part of the type. The old 12 values are still accepted and mapped (`SIGNED_CONTRACT` and `DRAFT_CONTRACT` → `CONTRACT`, `CONTRACT_ANNEX` → `ANNEX_ADDENDUM`, `PROTOCOL_DOCUMENT` → `PROTOCOL`, `IP_CERTIFICATE` → `OFFICIAL_RECORD`, `EMAIL` and `MEETING_NOTES` → `CORRESPONDENCE`, the rest → `OTHER`). Send the six. Contract and timeline run for `CONTRACT` and `ANNEX_ADDENDUM` only; a signed protocol stays a protocol. If triage never finished, those steps are `FAILED` with the model-unavailable `error`, the run is `PARTIAL`, `extraction.error` and `extractionMessage` explain it, and the section stays `NOT_STARTED`. `not a contract document` is only after a real classification. A file with a `FAILED` step is included in the next full Analyse.

**Also new.** `PATCH .../fields` accepts `{ "actions": [ … ] }` (up to 500, all-or-nothing, 400 with `index`, message `"Fields updated."`). `edit` and `gap` accept `groupPath` (+ optional `parentRecordId`) instead of `recordId`, including the first row of a repeatable group (§8). `POST .../sections/:key/extract` accepts `{ "cascade": true }` to re-extract the section and every section that reads it in one run; `GET /sections` items carry `dependents` (§5, §11).

**Review fields (do this).** `GET` section now returns every field of every group. A group with no saved row is one record with `id: null` and `placeholder: true`, and every field on it is `badge: "MISSING"`. Do not render “None found in the documents.” Render the fields. A field with a value includes `sources[]` (`documentName`, `page`, `quote`). Show the first document name under the value, then “+ N more” when there are more, and a Show in chatbot button. `option` and `option_multi` / `list` are dropdowns, not chips. Do not render a Read only badge. `derive.from` entries are links to that section and group. Details are in §4, §7, §8, and §13.

**Admin max projects.** `GET /api/admin/clients/:id` includes `projectCount`, the number of projects that client has already created. Under the Maximum projects field show `"{projectCount} created"`. Do not submit a `maxProjects` lower than `projectCount`. See `docs/frontend-client-management.md`.

**Token usage.** Do not send token counts from the tenant app. Time still comes from `POST /api/usage/heartbeat` (`docs/frontend-client-management.md`). Credits are written by the server when document triage, an extraction step, or section chat gets a model response, and they are attributed to the logged-in member. The admin client detail already returns `users[].tokenUsage` as integer credits (`max(1, ceil(tokens / 1000))` per call). A call that fails before a response adds nothing. Do not add a usage field to upload, extract, or chat requests.

---

## 1. What changed (do this migration in the frontend)

| v1 | v2 |
| --- | --- |
| Section keys `contract`, `genotype`, `phase`, `protocol`, `chronology` | 11 keys below. **`chronology` is now `timeline`.** |
| One extraction payload JSON per section (`extraction.payload`, `fieldMeta`) | A **field store**: records + fields. There is no `payload` on `GET .../sections/:key`. |
| `PATCH .../fields` with `{ fieldPath, value }` | `PATCH .../fields` with `{ action, recordId, fieldKey, ... }` |
| Extraction run has `sections[]` | Extraction run has `steps[]` (one document × one section × one part) |
| `?includePayload=true` | Ignored. Steps are always included on extraction GETs. |
| Confirm promotes typed tables (parties, phases, …) | Confirm only locks `SectionState`. Project detail map reads phase **records**. |
| Chat `apply_change` writes the draft | Same chatbot body. `fieldPath` is resolved onto the field store and the value is written. `reply.changes[]` still has `fieldPath`, `previousDisplay`, `newDisplay`. After `applied: true`, refetch `GET .../sections/:key`. |
| User filters are admin suggestions (`UserFilter`) | Per-project filter on the section (`ProjectSectionFilter`). Admin master filters stay admin-only; the SPA never fetches them. |

Old drafts are gone. Do not read `SectionExtraction`, `fieldMeta`, or `chronology`.

---

## 2. Section catalogue

Render tabs from `GET .../sections`, not from a hardcoded list. Order is `order` ascending (same as reading order).

| `key` | `label` | `kind` | Client module (403 if off) | Who fills it |
| --- | --- | --- | --- | --- |
| `contract` | Contract | `extractor` | `contract` | LLM, only after the file is classified as a contract, licence, or agreement. If triage never finished, the step is `FAILED`, not skipped |
| `genotype` | Genotype | `extractor` | `genotype` | LLM |
| `ip_right` | IP Rights | `extractor` | `ip_right` | LLM |
| `supply_chain` | Companies & Supply Chain | `extractor` | `model_supply_chain` | LLM |
| `quarantine` | Quarantine | `extractor` | `quarantine` | LLM |
| `timeline` | Timeline | `hybrid` | `timeline` | Same contract rule as `contract`, then a code pass from contract dates |
| `todo` | To-Do | `extractor` | `todo` | LLM |
| `protocol` | Protocol | `extractor` | `protocol` | LLM |
| `observation` | Observation | `extractor` | `field_observation` | LLM |
| `phase` | Phases | `extractor` | `phase` | LLM |
| `project_overview` | Overview | `deriver` | always on | Code at end of a full run. **Do not call extract on it.** |

`kind`:

- `extractor` — per-document LLM
- `hybrid` — LLM on some documents plus a code pass (`timeline`)
- `deriver` — no per-document step (`project_overview`)

### Module off

- Omitted from `GET .../sections`.
- Direct section URL returns **403** `{ "success": false, "message": "This module is not enabled for your organisation." }`
- Data is kept. When the module is turned back on, the old status and records show again. If that section was never extracted, status is `NOT_STARTED`. Show an **Extract** button that calls `POST .../sections/:key/extract`.

`project_overview` is always listed for a member who can open the project. It has no module id.

### Role visibility (Doc A)

`GET /projects/:id` still returns `sectionAccess` for the 7 Doc A tabs: `overview`, `genotype`, `supply_chain`, `phases`, `contracts`, `ip_rights`, `todo`. Values: `full` | `read` | `hidden`. `"own"` is served as `hidden`.

Map API keys onto those tabs:

| API `sectionKey` | `sectionAccess` key |
| --- | --- |
| `project_overview`, `quarantine` | `overview` |
| `genotype` | `genotype` |
| `supply_chain` | `supply_chain` |
| `phase`, `protocol`, `observation` | `phases` |
| `contract` | `contracts` |
| `ip_right` | `ip_rights` |
| `todo` | `todo` |
| `timeline` | not in the 7-tab map; Variety Manager only (same rule as old chronology) |

Writes (filter, extract, PATCH, confirm, chat) use the editor middleware: **creator or ACTIVE Variety Manager**. A role with `read` can `GET` the section and gets **403** on writes. `hidden` gets **403** on `GET` too (`"You do not have access to this section."`).

Unknown `sectionKey` on `GET` section: **400** `"Unknown section \"…\"."` after the module check. Disabled known keys fail the module check first (**403**).

---

## 3. Screen flow

```
Documents READY
  → POST /extractions          (full run, unprocessed docs only)
  → poll GET /extractions/latest until terminal
  → GET /sections              (tabs + status + chips)
  → GET /sections/:key/definition
  → GET /sections/:key         (records)
  → VM: PATCH fields, then POST confirm
```

Uploading more files later does **not** re-read old files. After those new files are `READY`, call `POST /extractions` again. That run only includes documents the server has not marked processed.

Re-read one section on **every** READY upload (including already processed): `POST /sections/:key/extract`.

Do not start extraction in the same tick as document `complete`. Text extraction is async. Poll the document until `status` is `READY` or `FAILED` (`docs/api/documents.md`). Triage (type, date, signed, relevant sections) runs **after** `READY` and is **not** on the document JSON. Starting extraction immediately is allowed: if triage has not finished, `relevantSections` is empty and the server plans every enabled per-document section. If triage has finished, only listed sections are planned for that file. Contract steps on a non-contract file end as `SKIPPED`.

---

## 4. Status, badges, chips

### Section status (`SectionState.status`)

| Value | UI |
| --- | --- |
| `NOT_STARTED` | Empty. Primary action: **Extract** (`POST .../extract`) if the user is VM and the section is not `project_overview`. |
| `EXTRACTING` | Spinner. Poll the extraction run. Do not treat fields as final. |
| `TO_REVIEW` | Review UI. |
| `CONFIRMED` | Locked. New extraction does not overwrite accepted values; it reopens the section to `TO_REVIEW` and adds candidates. Show confirmed date from `confirmedAt`. |

`upstreamChangedAt` (ISO string or null): an upstream section was confirmed. Show a non-blocking hint (“Upstream data changed — re-extract if you want this section updated”). The API does **not** re-run downstream sections on its own. The hint is not cleared by reading the section. A cascade section extract (§11) clears it on each dependent it re-extracts cleanly. It is set when **any** section is confirmed, onto `phase`, `protocol`, `observation`, and `project_overview` (not onto the section that was just confirmed).

### Field enums (on each field inside a record)

| Field | Values |
| --- | --- |
| `status` | `FOUND` \| `NOT_FOUND` \| `NOT_APPLICABLE` |
| `confidence` | `CONFIRMED` \| `PROVISIONAL` \| `CONFLICTING` |
| `review` | `PENDING` \| `ACCEPTED` \| `GAP` \| `EDITED` |

`value` is JSON: string, number, boolean, array, object, or `null`. Dates are strings. References may be a plain string **or** `{ "recordId": string \| null, "text": string }`. If you show a reference, prefer `text`. If `recordId` is missing, show the text as not linked. Do not crash on a string.

### Badge

Each field on `GET` section includes `badge`. Use that value. Do not recompute it.

| badge | When | What to show |
| --- | --- | --- |
| `MISSING` | No value. `status` may be `NOT_FOUND` or `NOT_APPLICABLE`. | Missing badge, the text “Value not found”, and Enter value. |
| `PROVISIONAL` | A value, not yet confirmed. | Provisional badge and the value. |
| `VALID` | Confirmed. | Valid badge and the value. |
| `CONFLICT` | Conflicting readings or more than one open candidate. | Conflict badge and the value. |
| `READ_ONLY` | Derived. `readOnly` is true. | The value, or “Value not found” when it is null. No badge. No Enter value. |

`NOT_APPLICABLE` means the field does not belong to this document. `NOT_FOUND` means it belongs and the document has no value. Both with a null value are `badge: "MISSING"`. Show them the same way.

`readOnly` fields are excluded from `chipCounts.all` and counted in `chipCounts.readOnly`. Do not render a Read only badge under the field name, including on Overview.

When `readOnly` is true and `value` is present, show the value. Each entry in the definition’s `derive.from` is its own link, not one concatenated label. `contract.term` opens Contract at the term group. `phase` opens Phase. `genotype.species` opens Genotype at species. Do not render `CONTRACT.TERMPHASE`.

### Chip counts

```
chipCounts: {
  all: number,          // stored, non-derived fields
  valid: number,
  provisional: number,
  conflict: number,
  missing: number,
  readOnly: number
}
```

Filter chips: ALL / VALID / PROVISIONAL / CONFLICT / MISSING. ALL is `chipCounts.all`, not the sum of badges (read-only rows sit outside `all`).

Counts include every field the section page shows, including a missing field that was never stored. Derived fields stay in `readOnly`, not in `all`. The server does **not** drop fields hidden by `showIf` or `contractTypes`. If the UI hides those, local counts can be lower than `chipCounts`. Prefer the server chips for the tab badge. The “nothing was saved” banner still uses stored fields only, so it can show while every field is Missing.

`requiredMissing` is on `GET` section. **Today it is always 0** (the rule evaluator is not given `required: true`). So a section full of MISSING fields can still have `canConfirm: true`. Conflict chips **do** block confirm. **Disable Confirm from `canConfirm` / `rules.blocking`, not from “any missing chip”.**

---

## 5. `GET /api/projects/:projectId/sections`

Auth: project route (tenant + project id). Not editor-only.

`200`:

```json
{
  "success": true,
  "sections": [
    {
      "key": "contract",
      "label": "Contract",
      "order": 1,
      "kind": "extractor",
      "status": "NOT_STARTED",
      "upstreamChangedAt": null,
      "confirmedAt": null,
      "chipCounts": {
        "all": 0,
        "valid": 0,
        "provisional": 0,
        "conflict": 0,
        "missing": 0,
        "readOnly": 0
      },
      "extractionMessage": null,
      "dependents": ["genotype", "ip_right", "supply_chain", "quarantine", "todo", "phase", "timeline", "protocol", "observation", "project_overview"]
    }
  ]
}
```

`dependents` is `string[]`: every section that reads this one, directly or through another section, in the order a cascade extract runs them. It only lists sections enabled for this client. It is `[]` for `project_overview`. Use it to label the cascade option and to know which sections to refetch after a cascade run. Do not hardcode the list.

No row in the database yet → `status: "NOT_STARTED"`. First `GET .../sections/:key` creates that row. Listing does not.

An empty store still returns `chipCounts`, not `null`. `missing` counts every defined field that has no value. `all` is 0 only when the section’s fields are all derived.

`extractionMessage` is `string | null`. Show it on the section card when it is not null. It is set after a finished run (`SUCCEEDED`, `PARTIAL`, or `FAILED`) when that section's steps `FAILED`, or when a dependent was skipped because its upstream failed. A successful extract that saved no fields is not an error: `extractionMessage` stays null and the section is `TO_REVIEW`. While the run is still `QUEUED` or `RUNNING` it is null; use `steps[].error` from the extraction poll instead. A model outage leaves contract and timeline at `NOT_STARTED` with this message, and the fields on the page are Missing.

---

## 6. `GET /api/projects/:projectId/sections/:sectionKey/definition`

Auth: section read (member + module + Doc A).

`200`:

```json
{
  "success": true,
  "sectionKey": "contract",
  "label": "Contract",
  "extractionPartCount": 3,
  "definition": []
}
```

`definition` is a tree. Each node:

Group:

```json
{
  "kind": "group",
  "key": "parties",
  "label": "Parties",
  "repeatable": true,
  "identity": ["name"],
  "contractTypes": null,
  "children": []
}
```

Field:

```json
{
  "kind": "field",
  "key": "title",
  "label": "Title",
  "type": "string",
  "options": null,
  "ref": null,
  "showIf": null,
  "contractTypes": null,
  "required": false,
  "derive": null,
  "uiGroup": "header",
  "combo": null,
  "readOnly": false
}
```

`type`: `string` | `text` | `int` | `decimal` | `date` | `date_dm` | `boolean` | `option` | `option_multi` | `list` | `ref` | `ref_multi`.

Render:

| type | control |
| --- | --- |
| `string`, `text` | input / textarea |
| `int`, `decimal` | number |
| `date` | date (ISO `YYYY-MM-DD` when you can) |
| `date_dm` | day-month, do not invent a year |
| `boolean` | checkbox |
| `option` | single-select dropdown from `options` |
| `option_multi`, `list` | multi-select dropdown; value is an array. Not chips. Languages, Role in this contract, and every other `option_multi` or `list` field use this control. |
| `ref`, `ref_multi` | show label text; link if `value.recordId` is set. `ref` on the definition is `{ "section", "group"? }` — the target section, not the stored id |

`showIf`: `{ "field": "<sibling key>", "equals"?: string, "in"?: string[] }`. Hide the field when the **same record** does not match. Missing sibling → hide.

`contractTypes`: string[] or null. When set, show the field only if this contract’s type is in the list. Read the type from the root record (the record with `groupPath: ""`) once that field exists. If you cannot find it, show the field.

`uiGroup: "header"`: those fields are the header box (title, type, signature, languages on Contract). There is no separate header group in the API.

`combo`: display hint that two fields are one visual pair. Still edit each `key` separately.

`repeatable: true`: zero or more records with the same `groupPath`. `identity` is for the server matcher; you may show those fields as the row title. **There is no add-record or delete-record endpoint.** Do not build “Add party” until that API exists. Extraction creates rows.

`extractionPartCount` > 1 (Contract) means the LLM is called in parts. The review UI is still one section. Ignore part index except on the extraction progress list.

Cache the definition per section key; it does not depend on the project.

---

## 7. `GET /api/projects/:projectId/sections/:sectionKey`

Auth: section read.

Calling this creates `SectionState` if missing (`NOT_STARTED`).

`200` body (fields are top-level next to `success`, not nested under `section`):

```json
{
  "success": true,
  "sectionKey": "genotype",
  "label": "Genotype",
  "kind": "extractor",
  "status": "TO_REVIEW",
  "upstreamChangedAt": null,
  "confirmedAt": null,
  "records": [
    {
      "id": "uuid",
      "groupPath": "",
      "parentRecordId": null,
      "sortOrder": 0,
      "origin": "AI",
      "tag": null,
      "deletedAt": null,
      "placeholder": false,
      "fields": [
        {
          "fieldKey": "name",
          "label": "Name",
          "value": "Smeralda",
          "status": "FOUND",
          "confidence": "PROVISIONAL",
          "review": "PENDING",
          "badge": "PROVISIONAL",
          "required": false,
          "readOnly": false,
          "candidates": [
            {
              "id": "uuid",
              "value": "Smeralda F1",
              "confidence": "PROVISIONAL",
              "tag": "CHATBOT",
              "state": "OPEN",
              "createdAt": "2026-11-23T00:00:00.000Z"
            }
          ],
          "sources": [
            {
              "documentId": "uuid",
              "documentName": "licence.pdf",
              "page": 2,
              "quote": "Smeralda"
            }
          ]
        }
      ]
    }
  ],
  "chipCounts": { "all": 1, "valid": 0, "provisional": 1, "conflict": 0, "missing": 0, "readOnly": 0 },
  "requiredMissing": 0,
  "reviewTabs": [{ "id": "gaps", "label": "Gaps" }],
  "rules": {
    "blocking": [],
    "warnings": [],
    "canConfirm": true
  },
  "canConfirm": true,
  "extractionMessage": null
}
```

`extractionMessage` is the same string as on the section list (`null` when there is nothing to say). Show it at the top of the section page.

How to lay out records:

- Render every group from the definition, in definition order. A group is never an empty state.
- `groupPath: ""` — root / header fields for the section. One row.
- Any other `groupPath` — one instance of that group (`parties`, `obligations`, `phase.location`, …). Several records can share a path. Sort by `sortOrder`, then creation (API already orders real rows that way).
- `placeholder: true` and `id: null` — extraction saved no row for that group. The fields are still there, each `badge: "MISSING"`. Show them. Do not show “None found in the documents.”
- A real record also includes every field of its group. A key extraction did not store is `badge: "MISSING"`, `value: null`, `status: "NOT_FOUND"`.
- `parentRecordId` — nest under that record when non-null. A nested placeholder with `parentRecordId: null` has no parent yet: show its fields, and hide Enter value until a parent row exists.
- `origin`: `AI` | `VM` | null (placeholder).
- `tag`: `NEW` | `UPDATE` | `CONFLICT` | `GAP_CLOSED` | `CHATBOT` | null. Optional ribbon. Do not depend on it; conflict UI uses candidates.
- `deletedAt` is always null here (soft-deleted rows are omitted).

`showIf` still hides a field when the same record does not match. That is separate from an empty group.

Under a field that has a value (`badge` is `PROVISIONAL`, `VALID`, or `CONFLICT`), when `sources.length > 0`:

- Show `sources[0].documentName`. If there are more, append `+ N more`.
- Show in chatbot sits on that same row. It does not appear on a missing field.

Missing fields do not show a source row.

`candidates` are **open only**. Chosen, rejected, and archived candidates are not returned.

`sources` on each field is the stored citation: `documentId`, `documentName`, `page`, `quote`. Empty array when there is none. Do not call the v1 evidence endpoint.

`rules.blocking[]`: `{ "id", "message", "type": "blocking" }`. Show `message` next to Confirm. `rules.warnings` is currently always `[]`. `canConfirm` duplicates `rules.canConfirm`.

`reviewTabs`: render a Gaps tab. The old `PATCH .../review-state` still exists if you need to remember that the tab was opened; it is not required for confirm.

Errors:

| Status | When |
| --- | --- |
| 400 | Unknown section key |
| 403 | Module off, or Doc A hidden, or not an active member |
| 404 | Project not in this tenant |

---

## 8. `PATCH /api/projects/:projectId/sections/:sectionKey/fields`

Auth: Variety Manager + module.

Body **replaces** the v1 `{ fieldPath, value }` body. Sending only `fieldPath` returns **400** `"Unknown field action \"undefined\"."` or `"recordId and fieldKey are required."`

```json
{ "action": "accept" | "edit" | "gap" | "choose" | "undo", "recordId": "uuid", "fieldKey": "name", "value": "…", "candidateId": "uuid", "reason": "optional string" }
```

| action | Required | Effect |
| --- | --- | --- |
| `accept` | `recordId`, `fieldKey` | `review=ACCEPTED`, `confidence=CONFIRMED`. **Does not close candidates.** If more than one OPEN candidate remains, the badge stays CONFLICT. Do not use Accept as “keep current” on a conflict. |
| `edit` | `recordId`, `fieldKey`, `value` | Sets `value`, `status=FOUND`, `review=EDITED`, `confidence=CONFIRMED`. This is the VM save. `reason` is stored and optional. |
| `gap` | `recordId`, `fieldKey` | `review=GAP`. Badge becomes MISSING even if `value` is still set. Use only to acknowledge a gap. |
| `choose` | `candidateId` | That candidate becomes the value (`FOUND`, `ACCEPTED`). Other OPEN candidates on that field become rejected and disappear from the next GET. |
| `undo` | `recordId`, `fieldKey` | Restores the field to the state it had before the latest accept, edit, gap, or choose, including `value`, `status`, `confidence`, `review`, and open candidates. |

`200`: same JSON shape as `GET` section (`success`, `message: "Field updated."`, records, chips, rules, `canConfirm`, `extractionMessage`). Replace local section state with this body.

`recordId` must be a record of this section in this project. Otherwise **400** `"recordId is not a record in this section."`

### Batch: `{ "actions": [ … ] }`

Send several actions at once (Accept all as valid, Keep all as gap):

```json
{
  "actions": [
    { "action": "accept", "recordId": "uuid", "fieldKey": "contract_title" },
    { "action": "gap", "recordId": "uuid", "fieldKey": "governing_law" }
  ]
}
```

- Each item is the same object as the single body.
- All actions run in one transaction. If one fails, **none** are saved. The response is **400** `{ "success": false, "message": "…", "index": 3 }`, where `index` is the 0-based position of the first failing action.
- `200` is one section payload, `message: "Fields updated."`.
- 1 to 500 actions. Empty array or more than 500 → **400**. The body limit on this route is 1 MB.
- Use one batch instead of one PATCH per field.

### Write a field that has no record yet

Enter value on a missing field saves with `edit`. Use the record `id` when it is set. When `id` is null (`placeholder: true`), omit `recordId` and send `groupPath`:

```json
{ "action": "edit", "groupPath": "obligations", "fieldKey": "description", "value": "Deliver the report" }
```

```json
{ "action": "edit", "groupPath": "", "fieldKey": "contract_title", "value": "Smeralda licence" }
```

- `groupPath` is `""` for header fields, or the group path (`"term"`, `"obligations"`, `"parties"`, `"species"`).
- `parentRecordId` is required when that group sits inside a repeatable group (`phase.location` needs the phase record id). Hide Enter value when the placeholder’s `parentRecordId` is null and `groupPath` contains a dot.
- A non-repeatable group reuses its one record. A repeatable group creates a new record (`origin: "VM"`). That first Enter value is the first row. Replace local state with the response and use the new `id` for the next field on that row.
- Several `edit` actions in one batch that omit `recordId` for the same `groupPath` and `parentRecordId` write the same new row.
- If the section was `NOT_STARTED`, it becomes `TO_REVIEW`.
- `edit` and `gap` with a `recordId` also work on a field that record never stored.

Errors:

| Status | message |
| --- | --- |
| 400 | Unknown action; `fieldKey is required.`; missing `recordId` (and no `groupPath`, or the action is not `edit` / `gap`); missing `candidateId` on choose |
| 400 | `Unknown groupPath "…" for this section.` / `parentRecordId is required for groupPath "…".` |
| 400 | `Unknown fieldKey "…" for groupPath "…".` / `"…" is read-only.` (derived field) |
| 400 | `Field not found. Use recordId and fieldKey from GET section.` (`accept` / `undo` on a field that was never stored) |
| 400 | Batch only: any of the above with `index` |
| 404 | `choose` and candidate id does not exist (`"Candidate not found."`), single body only. In a batch it is 400 with `index`. |
| 403 | Not VM, or module off |

There is **no** `POST/DELETE .../records`. Do not call it.

Conflict UI:

- Show the field’s current `value` and each `candidates[]` entry.
- Picking a candidate → `action: "choose"`.
- There is no “reject all and keep current” action that clears OPEN candidates. Accept will not clear a multi-candidate CONFLICT badge.

Reviewed fields (`ACCEPTED`, `EDITED`, `GAP`) and fields in a section that was `CONFIRMED` are not overwritten by a later extraction. New findings arrive as extra OPEN candidates and the section status becomes `TO_REVIEW`.

---

## 9. `PATCH /api/projects/:projectId/sections/:sectionKey/review-state`

Auth: VM.

Body: any JSON object. It is **shallow-merged** into `sectionState.reviewState` (for example `{ "gapsTabViewed": true }`).

`200`: full section payload (same as GET), `message: "Review state updated."`.

Not required to confirm.

---

## 10. `POST /api/projects/:projectId/sections/:sectionKey/confirm`

Auth: VM. Body: empty object is fine. `warningsAck` is ignored.

Server blocks when `rules.canConfirm` is false.

`200`: full section payload, `message: "Section confirmed."`, `status: "CONFIRMED"`, `confirmedAt` set.

`409`:

```json
{
  "success": false,
  "message": "Section cannot be confirmed until blocking rules pass.",
  "rules": { "blocking": [ { "id": "unresolved_conflicts", "message": "…", "type": "blocking" } ], "warnings": [], "canConfirm": false }
}
```

Show `rules.blocking[].message`. Do not confirm optimistically.

Confirming sets `upstreamChangedAt` on phase, protocol, observation, and overview so their tabs can show the hint. It does not start an extraction.

Confirming **Overview** is Create Project. Every other enabled section must already be `CONFIRMED`, or the call is `409` and Overview stays unconfirmed. On success the project `status` becomes `ACTIVE`. Other confirms leave the project `DRAFT`.

---

## 11. Extraction

### `POST /api/projects/:projectId/extractions`

Auth: VM. Body: none.

Reads **unprocessed** `READY` uploads only (`origin: UPLOAD`). Chatbot attachments are not included.

`202`:

```json
{
  "success": true,
  "message": "Extraction queued. Poll GET .../extractions/latest for progress.",
  "extraction": { }
}
```

`extraction` shape (also list / latest / by id):

```json
{
  "id": "uuid",
  "projectId": "uuid",
  "status": "QUEUED",
  "scope": "full",
  "documentIds": ["uuid"],
  "currentDocumentId": null,
  "currentSectionKey": null,
  "stepsDone": 0,
  "stepsTotal": 12,
  "promptHash": null,
  "modelId": null,
  "provider": "gemini",
  "inputTokens": 0,
  "outputTokens": 0,
  "startedAt": null,
  "completedAt": null,
  "error": null,
  "createdAt": "",
  "updatedAt": "",
  "steps": [
    {
      "id": "uuid",
      "documentId": "uuid",
      "sectionKey": "contract",
      "partIndex": 0,
      "status": "QUEUED",
      "skipReason": null,
      "modelId": null,
      "inputTokens": null,
      "outputTokens": null,
      "durationMs": null,
      "error": null,
      "createdAt": "",
      "updatedAt": ""
    }
  ]
}
```

Run `status`: `QUEUED` | `RUNNING` | `SUCCEEDED` | `PARTIAL` | `FAILED`.

- `PARTIAL` — run finished and at least one step `FAILED`. `error` is a one-line summary (how many sections failed, plus the first step's message). Show it. Still refetch sections; other steps may have data.
- `FAILED` — derive job failed or the run was marked failed. `error` is set.
- `SUCCEEDED` — no failed steps. Overview / timeline projection has been applied. Documents in `documentIds` whose steps are all `SUCCEEDED` or `SKIPPED` are processed and will not be in the next **full** run.

Step `status`: `QUEUED` | `RUNNING` | `SUCCEEDED` | `FAILED` | `SKIPPED`.

`steps[].error` is a short sentence, not the raw provider log. Show it whenever `status` is `FAILED`, including while the run is still `RUNNING`.

`skipReason` examples: `"not a contract document"`, `"code-only section"`, `"document missing"`. `SKIPPED` counts as done. Do not show it as an error.

Contract and timeline:

- Run them when the kind is `CONTRACT` or `ANNEX_ADDENDUM`. A licence is `CONTRACT`. A signed protocol is still `PROTOCOL` and is skipped here.
- `SKIPPED` + `skipReason: "not a contract document"` only after triage **succeeded** and the label is not one of those. Example: a protocol or an email.
- If triage never finished (model unavailable, quota, or still not done), the steps are `FAILED`, not skipped. `error` is `The extraction model is temporarily unavailable. Nothing was saved for this section. Try again in a few minutes.` Do not tell the user the file is not a contract. The section stays `NOT_STARTED`. The run becomes `PARTIAL`. The file stays eligible for the next full Analyse.

`partIndex` is 0-based. Contract may have several steps per document. Count them in `stepsTotal`. Do not merge parts in the UI.

Progress copy: `stepsDone` / `stepsTotal`, plus `currentSectionKey` and `currentDocumentId` while `RUNNING`. Map document id to `originalFilename` from the document list. Map section key to `label` from `GET /sections` or the definition.

`project_overview` does not appear in `steps`. It is filled when the run completes. `timeline` appears as steps and is also adjusted by the final code pass.

Poll `GET .../extractions/latest` about once a second while status is `QUEUED` or `RUNNING`. Stop on `SUCCEEDED`, `PARTIAL`, `FAILED`. Then `GET /sections` and the open section.

Errors:

| Status | message | extra |
| --- | --- | --- |
| 400 | `No unprocessed READY documents available for extraction.` | Upload new files and wait until READY, or use per-section extract to re-read old files |
| 400 | `No enabled sections to extract for this client.` | All extractor modules off |
| 409 | `An extraction run is already in progress for this project.` | `extraction` is present but **`steps` is omitted** on this 409. Poll latest. |
| 403 | editor / module | |

Only one active run per project. Disable the Analyse button while latest is `QUEUED` or `RUNNING`.

### `GET /api/projects/:projectId/extractions`

`200`: `{ "success": true, "count": number, "extractions": [ Extraction, … ] }` newest first. Each includes `steps`.

### `GET /api/projects/:projectId/extractions/latest`

`200`: `{ "success": true, "extraction": Extraction }` with `steps`.

`404`: `{ "success": false, "message": "No extraction run found for this project." }` — first-run empty state, not a hard error.

`?includePayload` does nothing. There is no `sections` array.

### `GET /api/projects/:projectId/extractions/:extractionRunId`

Same extraction object. `404` `"Extraction run not found."` if the id is not on this project.

### `POST /api/projects/:projectId/sections/:sectionKey/extract`

Re-reads **all** READY uploads for that one section (`scope` is `section:<key>`), including documents already processed by a full run.

Body (optional): `{ "cascade": true }`. Default `false` is the single-section behaviour.

`202`: `{ "success": true, "message": "Section re-extraction queued.", "extraction": <run> }`.

This `extraction` is the raw run (includes `steps`). Same fields as above. `scope` is `section:genotype` (example).

**Cascade** (`"cascade": true`) re-extracts the section and every section that reads it, in one run:

- `scope` is `section:<key>+cascade` (for example `section:contract+cascade`).
- `steps[]` lists the requested section first, then each dependent in `dependents` order from `GET /sections`. Every step has `sectionKey`. Progress works the same as a full run: `stepsDone` / `stepsTotal`, `currentSectionKey`.
- `project_overview` has no steps. It is re-derived when the run finishes.
- If any step of the requested section `FAILED`, every dependent step is `SKIPPED` with `skipReason: "upstream extract failed"` and `error: "Skipped because the <Label> extract failed. Nothing was changed in this section."`. Dependents keep their old data. The run ends `PARTIAL` with the usual summary. That skip text is also the dependent's `extractionMessage`.
- A dependent whose steps all finished without a failure (at least one `SUCCEEDED`) gets `upstreamChangedAt: null`. So does `project_overview` when the requested section did not fail.
- After the run, refetch `GET /sections` and the requested section plus its `dependents`.
- Cascade from `contract` re-runs almost every section. It costs one model call per section per document (three for contract). On the free tier it can hit the quota partway through.

Do **not** call this for `project_overview`. The server returns **400** `No extraction steps planned for section "project_overview".`

`timeline` is allowed. Non-contract documents are planned and then `SKIPPED`.

Same 409 message as full start, **without** an `extraction` object on the 409 body.

`400` `No unprocessed READY documents available for extraction.` also happens for section extract when there is **no** READY upload at all (the “unprocessed” word is misleading here: section scope still requires at least one READY upload).

While a full run is active, section extract returns 409. Wait.

Without `cascade`, downstream sections are not refreshed. They only get `upstreamChangedAt` when someone **confirms** a section.

Errors are the same with or without `cascade`: 400 for `project_overview` or no READY upload, 409 while any run is active.

---

## 12. Project user filter (VM only)

This is **not** the admin Master Filter and **not** the admin UserFilter suggestion inbox.

Latest version only. Each save inserts a new version. History is not listed.

### `GET .../sections/:sectionKey/filter`

`200`: `{ "success": true, "filter": null }` if none, or:

```json
{
  "success": true,
  "filter": {
    "projectId": "uuid",
    "sectionKey": "contract",
    "label": "Contract",
    "version": 2,
    "content": "text",
    "fileName": "notes.md",
    "mimeType": "text/markdown",
    "hasFile": true,
    "createdById": "uuid",
    "createdAt": "",
    "updatedAt": ""
  }
}
```

`content` may be `""` or `null`. `hasFile` means a storage key exists. After init-upload and **before** complete, `hasFile` can be true while `content` is still empty. Do not treat that as a saved file until complete returns.

### `PUT .../sections/:sectionKey/filter`

Save the text box.

```json
{ "content": "string", "reextract": false }
```

`200`: `{ "success": true, "filter": { … } }` (new version).

`content` omitted → stored as `""`.

**Do not send `reextract: true`.** The filter row is saved **before** extraction starts, and a 409 from a busy run is not turned into a JSON 409 (it can surface as 500) even though the text was saved. Two calls:

1. `PUT` with `reextract` omitted or false.
2. `POST .../sections/:key/extract` if the user chose “Save and re-extract”.

Large text: the JSON body limit is 50 KB (`docs/api/_conventions.md`). Longer instructions must be a file upload, not `PUT`.

### File upload

Extensions only (MIME is inferred; browsers may send an empty type for `.md`): `.md`, `.txt`, `.pdf`, `.docx`. Max **10 MB**.

1. `POST .../sections/:sectionKey/filter/init-upload`

```json
{ "fileName": "brief.pdf", "size": 12000 }
```

`size` must be an integer (bytes). Do not send a float.

`201`:

```json
{
  "success": true,
  "filter": { "…": "version row, content still empty" },
  "upload": { "url": "https://…", "method": "PUT", "headers": { "Content-Type": "application/pdf" } }
}
```

2. `PUT` the bytes to `upload.url` with `upload.headers`. Not the API host. No `Authorization` header on that PUT unless `headers` says so.

3. `POST .../sections/:sectionKey/filter/:filterId/complete`

`:filterId` is `filter.id` from step 1. Body `{}` or `{ "reextract": false }`. Same advice: do not set `reextract: true`; call extract yourself after 200.

`200`: `{ "success": true, "filter": { … content filled from the file … } }`.

Errors:

| Status | message |
| --- | --- |
| 400 | `File name is required.` / `Use a .md, .txt, .pdf, or .docx file.` / `File size is required.` / `File is larger than 10 MB.` / `File not found in storage.` |
| 404 | `Filter upload not found.` (complete before init, or wrong id) |
| 400 | Unknown section on save |

Presign expiry follows `NUBRED_PRESIGN_EXPIRES_SECONDS` (default 15 minutes). If complete says the file is missing, init again.

### `DELETE .../sections/:sectionKey/filter`

Does not erase history. Inserts a new version with `content: ""`.

`200`: `{ "success": true, "filter": { … empty … } }` or `"filter": null` if there was no row.

---

## 13. Chat

`POST .../sections/:sectionKey/chat` is the same v1 chatbot. Keep sending the v1 body: `message`, `intent`, `fieldPath`, `value`, `documentIds`, `history`. Full intent wiring is in `docs/api/chat.md`.

Intents: `usual`, `source`, `resolve_conflict`, `fill_missing`, `apply_change`.

`fieldPath` uses the section paths, including v2 keys:

- `contract_title`
- `term.effective_date`
- `parties[0].name_as_written`
- `phase[0].location[1].country`

`recordId` + `fieldKey` are also accepted. The current v1 client does not need to send them for save, conflict, or fill.

**Show in chatbot** (on a field that has a value): `intent: "source"`, `recordId`, and `fieldKey`. `message` may be omitted. Do not use this button on a missing field or a placeholder (`id: null`). A v1 source call with `fieldPath` still works.

**Conflict / missing / apply write the value.** `apply_change` with `fieldPath` + `value` (KEEP / CHANGE) writes immediately. `fill_missing` writes when the model finds a value. The field `review` becomes `EDITED`. A missing row is created, including the parent row for a nested group. Derived fields return 400.

`reply.changes[]` is the v1 card: `fieldPath`, `fieldLabel`, `previousValue`, `previousDisplay`, `newValue`, `newDisplay`. `recordId` and `fieldKey` are also on the card.

After `reply.applied` is true, refetch `GET .../sections/:key`. The review page reads `records`, not `extraction.payload`.

`429` `{ "success": false, "message" }` when the model returns a rate limit. Back off. Do not retry in a tight loop.

Chat attachments: `POST .../sections/:sectionKey/chat/documents/init-upload` is the same handler as project document init-upload (`docs/api/documents.md`). Those files are `origin: CHATBOT` and are **not** part of `POST /extractions`. Poll until `READY` before `fill_missing`.

---

## 14. `GET /api/projects/:projectId` phases (world map)

`phases` is no longer the old Phase table.

```json
"phases": [
  {
    "id": "record uuid",
    "name": "Trial",
    "sortOrder": 1,
    "countries": ["IT"],
    "location": null
  }
]
```

`countries` is an array. It may be empty. `name` falls back to `"Phase"`. `location` is whatever JSON is stored on the field, or null. Plot the map from `countries` only. Missing phase module or no records → `"phases": []`.

`sectionAccess` is unchanged (the 7 Doc A keys). Build the new tabs from `GET .../sections`, then hide a tab when its Doc A key is `hidden`.

---

## 15. Documents (unchanged upload, new pipeline behind it)

Keep the existing init → PUT → complete → poll flow.

Document JSON still does **not** include `detectedType`, `documentDate`, `signed`, `relevantSections`, `triagedAt`, or `processedAt`. You cannot show “triaged” or “already analysed” from `GET` document. Use the extraction run:

- Full run `documentIds` are the files in that run.
- A file is marked processed only when every step on it is `SUCCEEDED` or `SKIPPED`. A `FAILED` step (including contract/timeline when triage never finished) leaves the file eligible for the next full `POST /extractions`.
- A later full `POST /extractions` returns 400 if every READY upload was already processed. Re-read a processed file with `POST .../sections/:key/extract`.

`status: FAILED` and `failureReason` on the **document** still mean text extraction failed (or the job could not be queued). Do not start analysis on that document status. A triage failure is not this document status; it shows up as `FAILED` extraction steps.

---

## 16. Edge cases (implement these)

1. **409 while analysing.** One run per project. Analyse, per-section Extract, and Save-and-re-extract all share that lock. Poll latest; do not fire a second POST.
2. **PARTIAL run.** Show `extraction.error` and each `FAILED` step’s `error`. Also show `extractionMessage` on the section list and the section page. Other sections can still be `TO_REVIEW`. Contract and timeline stay `NOT_STARTED` when their steps failed because triage never finished.
3. **SKIPPED `not a contract document`.** Only after a successful triage whose kind is not `CONTRACT` or `ANNEX_ADDENDUM` (a protocol, email, certificate, or other file). Progress counts the skip as done. A model outage is `FAILED`, not this skip.
4. **Empty relevant triage.** All enabled per-document sections are planned. A finished triage list plans only those keys. The UI cannot see which happened.
5. **No READY files.** Both extract endpoints return 400. Keep the button disabled until at least one document is `READY`.
6. **Section extract on overview.** 400. Hide the button when `kind === "deriver"`.
7. **Module turned off mid-review.** Next call 403. Drop back to the section list.
8. **Confirmed section re-extracted.** Status returns to `TO_REVIEW`. Old `ACCEPTED` / `EDITED` / `GAP` values stay. New disagreements show up as OPEN candidates. Badge can become CONFLICT without the displayed value changing.
9. **Accept does not resolve a multi-candidate conflict.** Use `choose`.
10. **Undo restores the previous field state**, including `value`, badge inputs, and conflict candidates. Replace local section state with the PATCH response.
11. **Gap forces a MISSING badge** even when a value is still stored. Do not also clear the value in the UI.
12. **`canConfirm` can be true while MISSING chips &gt; 0.** Trust the server flag.
13. **`requiredMissing` is 0.** Do not build a “N required gaps” banner from it.
14. **Sources are on the field.** Use `fields[].sources`. Show in chatbot is `POST` chat with `intent: "source"`, `recordId`, and `fieldKey`.
15. **Enter value creates the first row.** A placeholder (`id: null`) is not saved until `PATCH` `edit` with `groupPath`. There is still no delete-row API.
16. **Filter PUT + reextract.** Avoid the flag (§12).
17. **Filter complete before PUT finishes.** 400 file not found. Retry complete once; if it still fails, init again.
18. **Delete filter** clears by writing an empty version. GET then shows `content: ""`, not `filter: null` (null only if nothing was ever saved).
19. **50 KB JSON.** Filter essays go through file upload.
20. **Chat save.** The v1 body writes the field. After `applied: true`, refetch `GET .../sections/:key`.
21. **`upstreamChangedAt`.** Hint only. Do not auto-POST extract.
22. **First `GET` section** creates `NOT_STARTED` even if the user only opened the tab. That is not an extraction.
23. **List sections before any open** still shows `NOT_STARTED`. Chips count the fields on the page, so Missing is already non-zero.
24. **Phase map** uses record ids, not the old phase ids. Do not cache v1 phase ids.
25. **`timeline` key.** Delete every `chronology` path, label, and poll.
26. **Overview after a full run** can stay `NOT_STARTED` if derive did not run (run `FAILED` before derive). If run is `SUCCEEDED`, refetch overview; status should be `TO_REVIEW` even when counts are zero.
27. **Rate limit 429** on any LLM route (extract is async via jobs, so the HTTP start call itself usually returns 202; chat returns 429). Jobs retry on the server. Keep polling the run; do not start a second run.
28. **Dates in JSON** are ISO strings. Compare `confirmedAt` / `upstreamChangedAt` as instants, display in local time.
29. **`groupPath` with dots** (`phase.location`) is one path string, not a cue to split unless you also use `parentRecordId`.
30. **Candidates array empty** means no open proposal. `confidence: CONFLICTING` with one candidate is still a CONFLICT badge (current value vs that candidate).

---

## 17. Suggested client state

- `sectionsByKey` from `GET /sections`.
- `definitionByKey` cached.
- `sectionDetail` replaced wholesale on GET, PATCH, confirm.
- `extraction` from latest poll; derive `isRunning` from status.
- Do not keep a parallel `payload` tree.

Invalidate `sectionDetail` when the polled run transitions to a terminal status.

---

## 18. Minimal VM test script

1. Upload a file, complete, poll until `READY`.
2. `POST /extractions` → 202, `stepsTotal` &gt; 0, `scope: "full"`.
3. Poll latest until not `QUEUED`/`RUNNING`.
4. `GET /sections` — enabled keys only, statuses no longer all `NOT_STARTED` for sections that had steps.
5. `GET /sections/contract/definition` — tree with `kind`.
6. `GET /sections/contract` — `records`, `chipCounts`, `canConfirm`.
7. `PATCH` `{ "action": "edit", "recordId", "fieldKey", "value": "Edited" }` → field `review` is `EDITED`.
8. If `canConfirm`, `POST confirm` → `status: "CONFIRMED"`. If not, show `rules.blocking`.
9. `PUT .../filter` `{ "content": "Prefer annex B" }` then `POST .../contract/extract` while no other run is active.
10. Second `POST /extractions` with no new READY file → 400 unprocessed.
11. `GET /projects/:id` → `phases` array from records (possibly empty).
