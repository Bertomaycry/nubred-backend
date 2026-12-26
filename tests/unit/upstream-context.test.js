import { getSection } from "../../src/modules/project/sections/registry.js";
import {
  contextTargets,
  formatRecordContext,
  recordsForQualifier,
} from "../../src/modules/project/extraction/upstream-context.js";

const party = {
  id: "party-1",
  groupPath: "parties",
  fieldValues: [
    { fieldKey: "name_as_written", value: "Grower Co", status: "FOUND" },
    { fieldKey: "signatory", value: "Ada", status: "FOUND" },
    { fieldKey: "signed", value: null, status: "NOT_FOUND" },
  ],
};

const obligation = {
  id: "obl-1",
  groupPath: "obligations",
  fieldValues: [
    { fieldKey: "responsible_party", value: "party-1", status: "FOUND" },
    { fieldKey: "description", value: "Deliver plants", status: "FOUND" },
  ],
};

describe("upstream context", () => {
  test("ip_right only asks for the referenced contract group and genotype field", () => {
    expect(contextTargets("ip_right", ["contract", "genotype", "ip_right"])).toEqual([
      { sectionKey: "contract", qualifier: "parties" },
      { sectionKey: "genotype", qualifier: "genotype_name" },
    ]);
  });

  test("contract has no upstream sections", () => {
    expect(contextTargets("contract", ["contract", "genotype"])).toEqual([]);
  });

  test("a group qualifier drops other contract rows and keeps identity fields", () => {
    const section = getSection("contract");
    const records = [party, obligation];
    expect(recordsForQualifier(section, records, "parties")).toEqual([party]);
    expect(formatRecordContext(section, records, "parties")).toBe(
      "party-1 | parties | name_as_written=Grower Co"
    );
  });
});
