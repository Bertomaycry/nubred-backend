Return a single JSON object with a `records` array.

Each record must include:
- `ref` (uuid or null)
- `group_path` (string)
- `parent_record_ref` (uuid or null, optional)
- `fields` (object keyed by field key)

Each field value object must include `value` and `status`. Include `quote` and `page` when status is `found`.

Omit a field instead of returning `not_found` when the schema allows a partial field list. Return `not_applicable` only when the field does not apply to this document. Keep each `quote` to at most 200 characters of verbatim text.

Prefer updating existing records when the document clearly refers to the same entity. Create a new record only when no identity match exists.

Do not wrap the JSON in markdown fences.