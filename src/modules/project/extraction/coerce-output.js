const STATUS_ALIASES = {
  found: "found",
  not_found: "not_found",
  notfound: "not_found",
  not_applicable: "not_applicable",
  notapplicable: "not_applicable",
};

const PLACEHOLDER_REFS = new Set(["", "null", "undefined", "root", "none"]);

export function normalizeRecordRef(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw || PLACEHOLDER_REFS.has(raw.toLowerCase())) return null;
  return raw;
}

function fieldsToObject(fields) {
  if (Array.isArray(fields)) {
    const out = {};
    for (const cell of fields) {
      if (!cell || typeof cell !== "object" || cell.key == null || cell.key === "") continue;
      out[String(cell.key)] = cell;
    }
    return out;
  }
  if (fields && typeof fields === "object") return fields;
  return {};
}

function coerceStatus(status) {
  const raw = String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return STATUS_ALIASES[raw] ?? status;
}

function coerceValue(value) {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) return value;
  return JSON.stringify(value);
}

const QUOTE_MAX_CHARS = 200;

function capQuote(quote) {
  if (quote == null || quote === "") return null;
  const text = String(quote).replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length <= QUOTE_MAX_CHARS ? text : text.slice(0, QUOTE_MAX_CHARS).trimEnd();
}

function coercePage(page) {
  if (page == null || page === "") return null;
  const parsed = Number(page);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Normalize model extract JSON so Zod can store it.
 * Haiku may change enum case, omit quote/page, or return empty refs.
 * @param {unknown} data
 */
export function coerceExtractionOutput(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.records)) return data;

  return {
    ...data,
    records: data.records.map((record) => {
      if (!record || typeof record !== "object") return record;
      const fields = {};
      for (const [key, cell] of Object.entries(fieldsToObject(record.fields))) {
        if (!cell || typeof cell !== "object") {
          fields[key] = cell;
          continue;
        }
        fields[key] = {
          ...cell,
          value: coerceValue(cell.value),
          status: coerceStatus(cell.status),
          quote: capQuote(cell.quote),
          page: coercePage(cell.page),
        };
      }
      return {
        ...record,
        ref: normalizeRecordRef(record.ref),
        parent_record_ref: normalizeRecordRef(record.parent_record_ref),
        fields,
      };
    }),
  };
}

/**
 * Zod still requires every field key on each record.
 * Claude returns a fields array and may omit keys.
 * @param {unknown} data
 * @param {string[]} fieldKeys
 */
export function completeExtractionFields(data, fieldKeys) {
  if (!data || typeof data !== "object" || !Array.isArray(data.records)) return data;
  const keys = fieldKeys ?? [];
  return {
    ...data,
    records: data.records.map((record) => {
      if (!record || typeof record !== "object") return record;
      const fields = { ...(record.fields ?? {}) };
      for (const key of keys) {
        if (fields[key] && typeof fields[key] === "object") continue;
        fields[key] = {
          value: null,
          status: "not_found",
          quote: null,
          page: null,
        };
      }
      return { ...record, fields };
    }),
  };
}
