import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import prisma from "../src/lib/prisma.js";
import { invalidateMasterFilterCache } from "../src/modules/master-filter/load-section.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIR = join(
  __dirname,
  "../docs/project-creation/MASTER_FILTERS_4_EACH_SECTION/MASTER_FILTERS_4_EACH_SECTION"
);

const FILES = {
  contract: "NuBred_MasterFilter_01_Contract_v0.10.md",
  genotype: "NuBred_MasterFilter_02_Genotypes_v0.2.md",
  ip_right: "NuBred_MasterFilter_03_IPRights_v0.6.md",
  supply_chain: "NuBred_MasterFilter_04_CompaniesSupplyChain_v0.4.md",
  quarantine: "NuBred_MasterFilter_05_Quarantine_v0.5.md",
  timeline: "NuBred_MasterFilter_06_Timeline_v0.7.md",
  todo: "NuBred_MasterFilter_07_ToDo_v0.6.md",
  protocol: "NuBred_MasterFilter_08_Protocol_v0.7.md",
  observation: "NuBred_MasterFilter_09_ObservationChronology_v0.3.md",
  phase: "NuBred_MasterFilter_10_Phases_v0.2.md",
  project_overview: "NuBred_MasterFilter_11_Overview_v0.3.md",
};

const rows = await prisma.masterFilter.findMany({
  orderBy: [{ sectionKey: "asc" }, { createdAt: "asc" }],
});

for (const row of rows) {
  const fileName = FILES[row.sectionKey];
  if (!fileName) continue;
  const content = readFileSync(join(DIR, fileName), "utf8");
  await prisma.masterFilter.update({
    where: { id: row.id },
    data: {
      content,
      fileName,
      sizeBytes: Buffer.byteLength(content),
      version: row.version + 1,
    },
  });
  invalidateMasterFilterCache(row.sectionKey);
  console.log(`${row.sectionKey}: ${row.content.length} -> ${content.length} chars`);
}

await prisma.$disconnect();
