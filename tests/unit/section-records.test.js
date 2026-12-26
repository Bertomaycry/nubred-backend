import { getSection } from "../../src/modules/project/sections/registry.js";
import {
  displayedChipCounts,
  serializeSectionPayload,
  storedChipAll,
} from "../../src/modules/project/field-store/serialize.js";
import { groupPathForField } from "../../src/modules/project/field-store/repository.js";

const state = { status: "TO_REVIEW", upstreamChangedAt: null, confirmedAt: null };

describe("section field rows", () => {
  test("a group with no saved record is listed as missing fields", () => {
    const section = getSection("contract");
    const body = serializeSectionPayload(section, state, [], []);
    const obligations = body.records.filter((record) => record.groupPath === "obligations");

    expect(obligations).toHaveLength(1);
    expect(obligations[0].id).toBeNull();
    expect(obligations[0].placeholder).toBe(true);
    expect(obligations[0].fields.map((field) => field.fieldKey)).toEqual([
      "responsible_party",
      "towards",
      "category",
      "description",
      "trigger",
      "deadline_or_frequency",
      "consequence_if_missed",
    ]);
    expect(obligations[0].fields.every((field) => field.badge === "MISSING" && field.value === null)).toBe(
      true
    );
    expect(storedChipAll(section, [])).toBe(0);
    expect(displayedChipCounts(section, []).chipCounts.missing).toBe(0);
    expect(displayedChipCounts(section, []).chipCounts.all).toBe(0);
  });

  test("a saved field keeps its source and unsaved siblings stay missing", () => {
    const section = getSection("contract");
    const record = {
      id: "rec-1",
      groupPath: "",
      parentRecordId: null,
      sortOrder: 0,
      origin: "AI",
      tag: null,
      deletedAt: null,
      fieldValues: [
        {
          fieldKey: "contract_title",
          value: "Smeralda",
          status: "FOUND",
          confidence: "PROVISIONAL",
          review: "PENDING",
          candidates: [],
        },
        {
          fieldKey: "other_type_description",
          value: null,
          status: "NOT_APPLICABLE",
          confidence: "PROVISIONAL",
          review: "PENDING",
          candidates: [],
        },
      ],
    };
    const body = serializeSectionPayload(section, state, [record], [
      {
        recordId: "rec-1",
        fieldKey: "contract_title",
        documentId: "doc-1",
        documentName: "licence.pdf",
        page: 2,
        quote: "Smeralda",
      },
    ]);
    const root = body.records.find((item) => item.groupPath === "" && item.id === "rec-1");
    const title = root.fields.find((field) => field.fieldKey === "contract_title");
    const languages = root.fields.find((field) => field.fieldKey === "languages");
    const other = root.fields.find((field) => field.fieldKey === "other_type_description");

    expect(title.badge).toBe("PROVISIONAL");
    expect(title.sources).toEqual([
      { documentId: "doc-1", documentName: "licence.pdf", page: 2, quote: "Smeralda" },
    ]);
    expect(languages.badge).toBe("MISSING");
    expect(languages.value).toBeNull();
    expect(languages.sources).toEqual([]);
    expect(other.status).toBe("NOT_APPLICABLE");
    expect(other.badge).toBe("MISSING");
    expect(body.chipCounts.missing).toBe(
      root.fields.filter(
        (field) =>
          field.badge === "MISSING" &&
          field.status !== "NOT_APPLICABLE" &&
          !field.readOnly
      ).length
    );
  });

  test("a derived overview field stays read-only and is not a missing chip", () => {
    const section = getSection("project_overview");
    const body = serializeSectionPayload(section, state, [], []);
    const start = body.records
      .find((record) => record.groupPath === "")
      .fields.find((field) => field.fieldKey === "start_date");

    expect(start.readOnly).toBe(true);
    expect(start.badge).toBe("READ_ONLY");
    expect(body.chipCounts.readOnly).toBeGreaterThan(0);
    expect(body.chipCounts.all).toBe(0);
  });

  test("a non-repeatable group is shown once", () => {
    const section = getSection("genotype");
    const species = (sortOrder, value) => ({
      id: `species-${sortOrder}`,
      groupPath: "species",
      parentRecordId: null,
      sortOrder,
      origin: "AI",
      tag: null,
      deletedAt: null,
      fieldValues: [
        {
          fieldKey: "species_name",
          value,
          status: "FOUND",
          confidence: "CONFIRMED",
          review: "PENDING",
          candidates: [],
        },
      ],
    });
    const genotypes = [0, 1].map((sortOrder) => ({
      id: `genotype-${sortOrder}`,
      groupPath: "genotype",
      parentRecordId: null,
      sortOrder,
      origin: "AI",
      tag: null,
      deletedAt: null,
      fieldValues: [],
    }));
    const body = serializeSectionPayload(
      section,
      state,
      [species(2, "Cherry"), species(0, "Apple"), ...genotypes],
      []
    );

    const shown = body.records.filter((record) => record.groupPath === "species");
    expect(shown).toHaveLength(1);
    expect(shown[0].id).toBe("species-0");
    expect(shown[0].fields.find((field) => field.fieldKey === "species_name").value).toBe("Apple");
    expect(body.records.filter((record) => record.groupPath === "genotype")).toHaveLength(2);
  });

  test("a nested group with no rows hangs off each parent record", () => {
    const section = getSection("phase");
    const phase = {
      id: "phase-1",
      groupPath: "phase",
      parentRecordId: null,
      sortOrder: 0,
      origin: "AI",
      tag: null,
      deletedAt: null,
      fieldValues: [],
    };
    const body = serializeSectionPayload(section, state, [phase], []);
    const locations = body.records.filter((record) => record.groupPath === "phase.location");

    expect(locations).toHaveLength(1);
    expect(locations[0].placeholder).toBe(true);
    expect(locations[0].parentRecordId).toBe("phase-1");
    expect(locations[0].fields.find((field) => field.fieldKey === "country").badge).toBe("MISSING");
  });

  test("quarantine values show only when they sit on the quarantine group", () => {
    const section = getSection("quarantine");
    expect(groupPathForField(section, "country")).toBe("quarantine");

    const onGroup = {
      id: "q-1",
      groupPath: "quarantine",
      parentRecordId: null,
      sortOrder: 0,
      origin: "AI",
      tag: null,
      deletedAt: null,
      fieldValues: [
        {
          fieldKey: "country",
          value: "US",
          status: "FOUND",
          confidence: "PROVISIONAL",
          review: "PENDING",
          candidates: [],
        },
      ],
    };
    const shown = serializeSectionPayload(section, state, [onGroup], []);
    const row = shown.records.find((record) => record.id === "q-1");
    expect(row.fields.find((field) => field.fieldKey === "country").value).toBe("US");
    expect(shown.chipCounts.provisional).toBe(1);

    const onRoot = { ...onGroup, id: "root-1", groupPath: "" };
    const hidden = serializeSectionPayload(section, state, [onRoot], []);
    expect(hidden.chipCounts.missing).toBe(0);
    expect(storedChipAll(section, [onRoot])).toBe(0);
  });
});
