import { field, group } from "../field-tree/index.js";

export const COUNTRIES = ["ISO 3166 country codes as option-multi entries"];
export const LANGUAGES = [
  "English",
  "Italian",
  "Spanish",
  "French",
  "German",
  "Polish",
  "Slovak",
  "Japanese",
  "Other",
];

export const CONTRACT_TYPES = [
  "A IVM Evaluation + Option",
  "B Full Commercial Licence",
  "C Nursery Propagation Licence",
  "D Fruit Producer Sublicence",
  "E Co-Breeding",
  "F Consulting",
  "Other",
];

export const CONTRACT_TYPE_A = CONTRACT_TYPES[0];
export const CONTRACT_TYPE_B = CONTRACT_TYPES[1];
export const CONTRACT_TYPE_C = CONTRACT_TYPES[2];
export const CONTRACT_TYPE_D = CONTRACT_TYPES[3];

export { field, group };
