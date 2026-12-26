import { field, group } from "../field-tree/index.js";
import {
  CONTRACT_TYPE_A,
  CONTRACT_TYPE_B,
  CONTRACT_TYPE_C,
  CONTRACT_TYPE_D,
  CONTRACT_TYPES,
  LANGUAGES,
} from "../_shared/field-helpers.js";

const RATE_BASIS_AMOUNT = ["Flat", "Per plant", "Per kg", "Per ha", "Embedded in price", "Other"];
const RATE_BASIS_PERCENT = ["% of royalties", "% of net"];

const headerFields = [
  field({ key: "contract_title", label: "Contract title", type: "string", uiGroup: "header" }),
  field({
    key: "contract_type",
    label: "Contract type",
    type: "option",
    options: CONTRACT_TYPES,
    uiGroup: "header",
  }),
  field({
    key: "other_type_description",
    label: "Other Type",
    type: "string",
    showIf: { field: "contract_type", equals: "Other" },
    uiGroup: "header",
  }),
  field({
    key: "signature_status",
    label: "Signature status",
    type: "option",
    options: ["Signed", "Partially signed", "Unsigned"],
    uiGroup: "header",
  }),
  field({
    key: "languages",
    label: "Languages",
    type: "option_multi",
    options: LANGUAGES,
    uiGroup: "header",
  }),
];

const partiesGroup = group({
  key: "parties",
  label: "Parties",
  repeatable: true,
  identity: ["name_as_written"],
  children: [
    field({ key: "name_as_written", label: "Name as written", type: "string" }),
    field({ key: "company", label: "Company", type: "ref", ref: { section: "supply_chain", group: "company" } }),
    field({
      key: "role_in_this_contract",
      label: "Role in this contract",
      type: "option_multi",
      options: [
        "Breeder",
        "Principal",
        "Licensor",
        "IVM",
        "Licensee",
        "Nursery",
        "Grower",
        "Distributor / Marketer",
        "Association of Producers",
        "Consultant",
        "LPM",
        "Contractor",
        "Other",
      ],
    }),
    field({ key: "defined_term", label: "Defined term in contract", type: "string" }),
    field({ key: "acting_on_behalf_of", label: "Acting on behalf of", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "signatory", label: "Signatory", type: "string", combo: "signatory" }),
    field({ key: "signatory_title", label: "Signatory title", type: "string", combo: "signatory" }),
    field({ key: "signed", label: "Signed", type: "boolean" }),
    field({
      key: "signature_date",
      label: "Signature date",
      type: "date",
      showIf: { field: "signed", equals: "true" },
    }),
  ],
});

const subjectGroup = group({
  key: "subject",
  label: "Subject",
  children: [
    field({ key: "varieties_covered", label: "Varieties covered", type: "ref_multi", ref: { section: "genotype" } }),
    field({ key: "trademarks_licensed", label: "Trademarks licensed", type: "ref_multi", ref: { section: "ip_right" } }),
    field({
      key: "material_supplied",
      label: "Material and know-how supplied",
      type: "option_multi",
      options: [
        "Propagating material",
        "Mother plants",
        "Finished plants",
        "Technical information / know-how",
        "Data and results",
        "Other",
      ],
    }),
  ],
});

const termGroup = group({
  key: "term",
  label: "Term",
  children: [
    field({ key: "effective_date", label: "Effective date", type: "date" }),
    field({
      key: "end_rule",
      label: "End rule",
      type: "option",
      options: ["Fixed date", "Until PBR expiry", "Indefinite", "Other"],
    }),
    field({
      key: "end_date",
      label: "End date",
      type: "date",
      showIf: { field: "end_rule", in: ["Fixed date", "Until PBR expiry"] },
    }),
    field({ key: "renewal", label: "Renewal", type: "option", options: ["None", "Automatic", "By agreement"] }),
    field({
      key: "renewal_notice_days",
      label: "Renewal notice (days)",
      type: "int",
      showIf: { field: "renewal", equals: "Automatic" },
    }),
    field({ key: "conditions_precedent", label: "Conditions precedent", type: "list" }),
  ],
});

const rightsGroup = group({
  key: "rights_granted",
  label: "Rights granted",
  repeatable: true,
  identity: ["right_type", "grantor", "grantee"],
  children: [
    field({
      key: "right_type",
      label: "Right type",
      type: "option",
      options: [
        "Propagation",
        "Cultivation",
        "Sale of plants",
        "Commercialisation of fruit",
        "TM use",
        "Trial and evaluation",
        "Breeding",
        "Club project",
        "Service",
        "Other",
      ],
    }),
    field({ key: "grantor", label: "Grantor", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "grantee", label: "Grantee", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "right_status", label: "Status", type: "option", options: ["Granted", "Option", "Future"] }),
    field({ key: "exclusivity", label: "Exclusivity", type: "option", options: ["Exclusive", "Non-exclusive", "Conditional"] }),
    field({
      key: "exclusivity_condition",
      label: "Exclusivity condition",
      type: "string",
      showIf: { field: "exclusivity", equals: "Conditional" },
    }),
    field({ key: "territory_as_written", label: "Territory (as written)", type: "string", combo: "territory" }),
    field({ key: "countries", label: "Countries", type: "option_multi", options: ["ISO3166"], combo: "territory" }),
    field({ key: "limits", label: "Limits", type: "string" }),
    field({ key: "sublicensable", label: "Sublicensable", type: "option", options: ["No", "With approval", "Yes"] }),
  ],
});

const optionGroup = group({
  key: "option_rights",
  label: "Option and preferential rights",
  repeatable: true,
  contractTypes: [CONTRACT_TYPE_A, CONTRACT_TYPE_B, "A", "B"],
  identity: ["kind", "holder"],
  children: [
    field({ key: "kind", label: "Kind", type: "option", options: ["Option", "Exclusive negotiation", "ROFR", "Other"] }),
    field({ key: "holder", label: "Holder", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "applies_to_varieties", label: "Applies to varieties", type: "ref_multi", ref: { section: "genotype" } }),
    field({ key: "start_trigger", label: "Start trigger", type: "string", combo: "window" }),
    field({ key: "window_length_days", label: "Window length (days)", type: "int", combo: "window" }),
    field({ key: "terms_agreed", label: "Terms agreed in advance", type: "string" }),
    field({ key: "consequence_if_not_exercised", label: "Consequence if not exercised", type: "string" }),
    field({ key: "cost_reimbursement_rule", label: "Cost reimbursement rule", type: "string" }),
  ],
});

const parcelsGroup = group({
  key: "parcels",
  label: "Parcels",
  repeatable: true,
  contractTypes: [CONTRACT_TYPE_D, "D"],
  identity: ["parcel_reference"],
  children: [
    field({ key: "parcel_reference", label: "Parcel reference", type: "string" }),
    field({ key: "coordinates", label: "Coordinates", type: "string" }),
    field({ key: "area_ha", label: "Area (ha)", type: "decimal" }),
    field({ key: "variety", label: "Variety", type: "ref", ref: { section: "genotype" } }),
    field({ key: "planting_year", label: "Planting year", type: "int" }),
  ],
});

const quantitiesGroup = group({
  key: "quantities",
  label: "Quantities",
  repeatable: true,
  contractTypes: [CONTRACT_TYPE_B, CONTRACT_TYPE_C, "B", "C"],
  identity: ["variety", "period"],
  children: [
    field({ key: "variety", label: "Variety", type: "ref", ref: { section: "genotype" } }),
    field({ key: "period", label: "Period", type: "string" }),
    field({ key: "minimum", label: "Minimum", type: "int", combo: "quantity" }),
    field({ key: "maximum", label: "Maximum", type: "int", combo: "quantity" }),
    field({
      key: "unit",
      label: "Unit",
      type: "option",
      options: ["Plants", "Mother plants", "Kg", "Ha", "Other"],
      combo: "quantity",
    }),
    field({ key: "tolerance_percent", label: "Tolerance (%)", type: "decimal", combo: "tolerance" }),
    field({ key: "recovery_period", label: "Recovery period", type: "string", combo: "tolerance" }),
    field({ key: "consequence_if_not_met", label: "Consequence if not met", type: "string" }),
    field({
      key: "finished_plants_per_mother_plant",
      label: "Finished plants per mother plant",
      type: "decimal",
      contractTypes: [CONTRACT_TYPE_C, "C"],
    }),
  ],
});

const paymentsGroup = group({
  key: "payments",
  label: "Payments",
  repeatable: true,
  identity: ["kind", "payer", "payee"],
  children: [
    field({
      key: "kind",
      label: "Kind",
      type: "option",
      options: [
        "Entry fee",
        "Option fee",
        "Royalty",
        "Plant price",
        "Service fee",
        "Revenue share",
        "Cost reimbursement",
        "Other",
      ],
    }),
    field({ key: "payer", label: "Payer", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "payee", label: "Payee", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({
      key: "rate_basis",
      label: "Basis",
      type: "option",
      options: ["Flat", "Per plant", "Per kg", "Per ha", "% of royalties", "% of net", "Embedded in price", "Other"],
      combo: "rate",
    }),
    field({
      key: "rate_amount",
      label: "Amount",
      type: "decimal",
      showIf: { field: "rate_basis", in: RATE_BASIS_AMOUNT },
      combo: "rate",
    }),
    field({ key: "rate_currency", label: "Currency", type: "string", combo: "rate" }),
    field({
      key: "rate_percentage",
      label: "Percentage",
      type: "decimal",
      showIf: { field: "rate_basis", in: RATE_BASIS_PERCENT },
      combo: "rate",
    }),
    field({ key: "applies_to_varieties", label: "Applies to varieties", type: "ref_multi", ref: { section: "genotype" } }),
    field({ key: "timing", label: "Timing", type: "string" }),
    field({ key: "conditions", label: "Conditions", type: "string" }),
    field({ key: "late_payment", label: "Late payment", type: "string" }),
    field({ key: "tax_clause", label: "Tax clause", type: "string" }),
  ],
});

const obligationsGroup = group({
  key: "obligations",
  label: "Obligations",
  repeatable: true,
  identity: ["responsible_party", "category", "description"],
  children: [
    field({ key: "responsible_party", label: "Responsible party", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "towards", label: "Towards", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({
      key: "category",
      label: "Category",
      type: "option",
      options: ["Service", "Report", "Notification", "Approval", "Supply", "Quality", "Access and inspection", "Insurance", "Other"],
    }),
    field({ key: "description", label: "Description", type: "string" }),
    field({ key: "trigger", label: "Trigger", type: "string", combo: "timing" }),
    field({ key: "deadline_or_frequency", label: "Deadline or frequency", type: "string", combo: "timing" }),
    field({ key: "consequence_if_missed", label: "Consequence if missed", type: "string" }),
  ],
});

const restrictionsGroup = group({
  key: "restrictions",
  label: "Restrictions",
  repeatable: true,
  identity: ["kind", "applies_to"],
  children: [
    field({
      key: "kind",
      label: "Kind",
      type: "option",
      options: [
        "Non-compete",
        "Breeding limitation",
        "Supply exclusivity",
        "Sales or channel limit",
        "TM use limit",
        "No sub-contracting or assignment",
        "Change of authorised party",
        "Authorised crosses only",
        "Confidentiality",
        "Other",
      ],
    }),
    field({ key: "applies_to", label: "Applies to", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "description", label: "Description", type: "string" }),
    field({ key: "territory", label: "Territory", type: "string" }),
    field({ key: "duration_after_termination", label: "Duration after termination", type: "string" }),
  ],
});

const ipOwnershipGroup = group({
  key: "ip_ownership",
  label: "IP ownership",
  repeatable: true,
  identity: ["asset"],
  children: [
    field({
      key: "asset",
      label: "Asset",
      type: "option",
      options: [
        "Background genotypes",
        "New genotypes",
        "EDVs",
        "Sideground",
        "Data and results",
        "Propagating material",
      ],
    }),
    field({
      key: "owner",
      label: "Owner",
      type: "ref_multi",
      ref: { section: "contract", group: "parties" },
      combo: "ownership",
    }),
    field({ key: "ownership_share", label: "Ownership share (%)", type: "decimal", combo: "ownership" }),
    field({ key: "rule", label: "Rule", type: "string" }),
    field({ key: "notification_or_delivery_duty", label: "Notification or delivery duty", type: "string" }),
    field({
      key: "filing_responsibility",
      label: "Filing responsibility",
      type: "ref",
      ref: { section: "contract", group: "parties" },
    }),
  ],
});

const terminationGroup = group({
  key: "termination",
  label: "Termination",
  repeatable: true,
  identity: ["kind", "who_may_terminate"],
  children: [
    field({
      key: "kind",
      label: "Kind",
      type: "option",
      options: ["Express", "Ordinary", "Quantity failure", "Change of control", "Other"],
    }),
    field({
      key: "who_may_terminate",
      label: "Who may terminate",
      type: "ref",
      ref: { section: "contract", group: "parties" },
    }),
    field({ key: "trigger_event", label: "Trigger event", type: "string" }),
    field({ key: "notice_days", label: "Notice (days)", type: "int" }),
    field({ key: "steps_before_termination", label: "Steps before termination", type: "string" }),
  ],
});

const penaltiesGroup = group({
  key: "penalties",
  label: "Penalties",
  repeatable: true,
  identity: ["trigger_event", "payer", "payee"],
  children: [
    field({ key: "trigger_event", label: "Trigger event", type: "string" }),
    field({ key: "payer", label: "Payer", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({ key: "payee", label: "Payee", type: "ref", ref: { section: "contract", group: "parties" } }),
    field({
      key: "unit",
      label: "Unit",
      type: "option",
      options: ["Flat", "Per plant", "Per kg", "Per ha", "Multiple of royalties", "Other"],
      combo: "penalty_rate",
    }),
    field({ key: "amount", label: "Amount", type: "decimal", combo: "penalty_rate" }),
    field({
      key: "currency",
      label: "Currency",
      type: "option",
      options: ["ISO4217"],
      combo: "penalty_rate",
    }),
    field({ key: "pay_first_dispute_later", label: "Pay first, dispute later", type: "boolean" }),
  ],
});

const survivalGroup = group({
  key: "survival",
  label: "Survival and after termination",
  repeatable: true,
  identity: ["type", "subject"],
  children: [
    field({
      key: "type",
      label: "Type",
      type: "option",
      options: ["Survives", "Must be done after termination"],
    }),
    field({
      key: "subject",
      label: "Subject",
      type: "option",
      options: ["Confidentiality", "IP ownership", "Plant destruction", "Continuity protection", "Other"],
    }),
    field({ key: "duration_or_deadline", label: "Duration or deadline", type: "string" }),
    field({ key: "details", label: "Details", type: "text" }),
  ],
});

const disputeGroup = group({
  key: "dispute_resolution",
  label: "Dispute resolution",
  children: [
    field({ key: "governing_law", label: "Governing law", type: "string" }),
    field({ key: "forum_type", label: "Forum type", type: "option", options: ["Court", "Arbitration"], combo: "forum" }),
    field({ key: "court_or_arbitration_body", label: "Court or arbitration body", type: "string", combo: "forum" }),
    field({
      key: "arbitration_details",
      label: "Arbitration details",
      type: "string",
      showIf: { field: "forum_type", equals: "Arbitration" },
      combo: "forum",
    }),
    field({ key: "unilateral_derogation_right", label: "Unilateral derogation right", type: "string" }),
    field({ key: "prevailing_language", label: "Prevailing language", type: "option", options: LANGUAGES }),
  ],
});

const relatedContractsGroup = group({
  key: "related_contracts",
  label: "Related contracts",
  repeatable: true,
  identity: ["link_kind", "related_contract"],
  children: [
    field({
      key: "link_kind",
      label: "Link kind",
      type: "option",
      options: ["Head", "Downstream required", "Amends", "Supersedes", "Variant"],
    }),
    field({
      key: "related_contract",
      label: "Related contract",
      type: "ref",
      ref: { section: "contract" },
    }),
    field({
      key: "must_be_signed_by",
      label: "Must be signed by",
      type: "ref",
      ref: { section: "contract", group: "parties" },
    }),
    field({ key: "notes", label: "Notes", type: "text" }),
  ],
});

const annexesGroup = group({
  key: "annexes",
  label: "Annexes",
  repeatable: true,
  identity: ["annex_label"],
  children: [
    field({ key: "annex_label", label: "Annex label", type: "string" }),
    field({ key: "content", label: "Content", type: "string" }),
    field({ key: "included_in_uploaded_file", label: "Included in uploaded file", type: "boolean" }),
  ],
});

const extractionParts = [
  {
    key: "header_parties_subject_term",
    label: "Header, parties, subject, term",
    nodes: [...headerFields, partiesGroup, subjectGroup, termGroup],
  },
  {
    key: "rights_options",
    label: "Rights and options",
    nodes: [rightsGroup, optionGroup],
  },
  {
    key: "parcels_quantities",
    label: "Parcels and quantities",
    nodes: [parcelsGroup, quantitiesGroup],
  },
  {
    key: "payments_obligations",
    label: "Payments and obligations",
    nodes: [paymentsGroup, obligationsGroup],
  },
  {
    key: "restrictions_ip",
    label: "Restrictions and IP ownership",
    nodes: [restrictionsGroup, ipOwnershipGroup],
  },
  {
    key: "termination_penalties_survival",
    label: "Termination, penalties, survival",
    nodes: [terminationGroup, penaltiesGroup, survivalGroup],
  },
  {
    key: "dispute_related_annexes",
    label: "Dispute, related contracts, annexes",
    nodes: [disputeGroup, relatedContractsGroup, annexesGroup],
  },
];

function combineContractParts(parts, key, label) {
  return {
    key,
    label,
    sourcePartKeys: parts.map((part) => part.key),
    nodes: parts.flatMap((part) => part.nodes),
  };
}

/** @type {import("../field-tree/types.js").SectionFieldTree} */
export const contractFieldTree = {
  sectionKey: "contract",
  contextFields: [],
  children: [
    ...headerFields,
    partiesGroup,
    subjectGroup,
    termGroup,
    rightsGroup,
    optionGroup,
    parcelsGroup,
    quantitiesGroup,
    paymentsGroup,
    obligationsGroup,
    restrictionsGroup,
    ipOwnershipGroup,
    terminationGroup,
    penaltiesGroup,
    survivalGroup,
    disputeGroup,
    relatedContractsGroup,
    annexesGroup,
  ],
  extractionParts,
  claudeExtractionParts: [
    combineContractParts(extractionParts.slice(0, 4), "commercial_terms", "Header through obligations"),
    combineContractParts(extractionParts.slice(4), "restrictions_close", "Restrictions through annexes"),
  ],
};
