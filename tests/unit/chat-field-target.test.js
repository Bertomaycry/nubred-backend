import { getSection } from "../../src/modules/project/sections/registry.js";
import { resolveFieldTarget } from "../../src/modules/project/chat/field-target.js";
import { recordsToPayload } from "../../src/modules/project/field-store/payload.js";

describe("chat field targets", () => {
  test("resolves v1 paths onto contract and phase records", () => {
    const contract = getSection("contract");
    const contractRecords = [
      {
        id: "root-1",
        groupPath: "",
        parentRecordId: null,
        sortOrder: 0,
        fieldValues: [{ fieldKey: "contract_title", value: "Licence" }],
      },
      {
        id: "term-1",
        groupPath: "term",
        parentRecordId: null,
        sortOrder: 0,
        fieldValues: [{ fieldKey: "effective_date", value: "2024-01-01" }],
      },
      {
        id: "party-1",
        groupPath: "parties",
        parentRecordId: null,
        sortOrder: 0,
        fieldValues: [
          { fieldKey: "name_as_written", value: "Acme" },
          { fieldKey: "role_in_this_contract", value: ["Breeder"] },
        ],
      },
    ];

    expect(resolveFieldTarget(contract, contractRecords, { fieldPath: "contract_title" })).toMatchObject({
      recordId: "root-1",
      fieldKey: "contract_title",
      value: "Licence",
    });
    expect(resolveFieldTarget(contract, contractRecords, { fieldPath: "languages[0]" })).toMatchObject({
      recordId: "root-1",
      fieldKey: "languages",
      fieldPath: "languages",
      type: "option_multi",
    });
    expect(
      resolveFieldTarget(contract, contractRecords, {
        fieldPath: "parties[0].role_in_this_contract[0]",
      })
    ).toMatchObject({
      recordId: "party-1",
      fieldKey: "role_in_this_contract",
      fieldPath: "parties[0].role_in_this_contract",
    });
    expect(resolveFieldTarget(contract, contractRecords, { fieldPath: "term.effective_date" })).toMatchObject({
      recordId: "term-1",
      fieldKey: "effective_date",
      value: "2024-01-01",
    });
    expect(
      resolveFieldTarget(contract, contractRecords, { fieldPath: "parties[0].name_as_written" })
    ).toMatchObject({
      recordId: "party-1",
      fieldKey: "name_as_written",
      value: "Acme",
    });
    expect(
      resolveFieldTarget(contract, contractRecords, { recordId: "party-1", fieldKey: "name_as_written" })
    ).toMatchObject({
      fieldPath: "parties[0].name_as_written",
      value: "Acme",
    });

    const phase = getSection("phase");
    const phaseRecords = [
      {
        id: "phase-1",
        groupPath: "phase",
        parentRecordId: null,
        sortOrder: 0,
        fieldValues: [{ fieldKey: "phase_name", value: "Trial" }],
      },
      {
        id: "loc-1",
        groupPath: "phase.location",
        parentRecordId: "phase-1",
        sortOrder: 0,
        fieldValues: [{ fieldKey: "country", value: "IT" }],
      },
      {
        id: "loc-2",
        groupPath: "phase.location",
        parentRecordId: "phase-1",
        sortOrder: 1,
        fieldValues: [{ fieldKey: "country", value: "MA" }],
      },
    ];

    expect(
      resolveFieldTarget(phase, phaseRecords, { fieldPath: "phase[0].location[1].country" })
    ).toMatchObject({
      recordId: "loc-2",
      fieldKey: "country",
      parentRecordId: "phase-1",
      value: "MA",
    });
  });

  test("a missing row still names the field so chat can create it", () => {
    const contract = getSection("contract");
    const target = resolveFieldTarget(contract, [], { fieldPath: "parties[0].name_as_written" });
    expect(target.recordId).toBeNull();
    expect(target.fieldKey).toBe("name_as_written");
    expect(target.groupPath).toBe("parties");
    expect(target.chain).toEqual([{ groupPath: "parties", index: 0, recordId: null }]);
  });

  test("payload keeps non-repeatable groups as objects and nests children", () => {
    const contract = getSection("contract");
    const payload = recordsToPayload(
      [
        {
          id: "term-1",
          groupPath: "term",
          parentRecordId: null,
          sortOrder: 0,
          fieldValues: [{ fieldKey: "effective_date", value: "2024-01-01" }],
        },
      ],
      contract
    );
    expect(payload.term.effective_date).toBe("2024-01-01");

    const phase = getSection("phase");
    const nested = recordsToPayload(
      [
        {
          id: "phase-1",
          groupPath: "phase",
          parentRecordId: null,
          sortOrder: 0,
          fieldValues: [{ fieldKey: "phase_name", value: "Trial" }],
        },
        {
          id: "loc-1",
          groupPath: "phase.location",
          parentRecordId: "phase-1",
          sortOrder: 0,
          fieldValues: [{ fieldKey: "country", value: "IT" }],
        },
      ],
      phase
    );
    expect(nested.phase[0].location[0].country).toBe("IT");
  });
});
