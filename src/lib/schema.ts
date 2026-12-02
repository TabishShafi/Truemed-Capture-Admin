import type { FieldType } from "./db";
import type { Citation } from "./types";

/**
 * Canonical requisition schema (README §5, flattened to match the review-workspace
 * field cards). Engine A (Azure OpenAI vision) is prompted to emit exactly these keys.
 * Engine B (Azure Document Intelligence) returns free-form layout labels, so each
 * field also carries label aliases used to find its value in Engine B's output —
 * this alias layer is what makes cross-engine comparison possible at all.
 */
export interface CanonicalField {
  id: string;
  label: string;
  section: string;
  /**
   * An extra sentence for the extractor when the label alone is ambiguous.
   *
   * "Collected By" is the case that forced it: on a requisition that also names
   * an ordering provider, an authorizing provider and a practice full of
   * physicians, a bare "Collected By" invites the model to return whichever
   * clinician it noticed first. The hint is sent to every pipeline — appended to
   * the JSON Schema description and to the Azure prompt — so all four are asking
   * the same question.
   */
  hint?: string;
  fieldType: FieldType;
  sortOrder: number;
  /** Lowercased label fragments to match against Engine B's key-value pair labels. */
  aliases: string[];
}

export const CANONICAL_FIELDS: CanonicalField[] = [
  // FIRST, in a section of its own: the reviewer settles what kind of order
  // this is before anything else (the review screen opens on it). Goes out as
  // RequisitionType on both order APIs (requisitionTypes.ts has the numbers).
  {
    id: "requisitionType",
    label: "Requisition Type",
    section: "Requisition",
    fieldType: "select",
    sortOrder: -1,
    aliases: ["requisition type", "order type", "test type"],
    hint: "Blood, Tox, Infectious Disease or PGx — what kind of requisition this form is.",
  },
  // Ids are spelled out rather than abbreviated because they are ALSO the
  // JSON keys handed to the field-filling LLM — they're the model's primary
  // hint about what to extract, so "middleInitial" carries meaning that "mi"
  // does not. (fillFieldsFromText.ts additionally passes each field's label
  // and section, so the model knows whose phone/address is being asked for.)
  { id: "lastName", label: "Last Name", section: "Patient Information", fieldType: "text", sortOrder: 0, aliases: ["last name", "surname"] },
  { id: "firstName", label: "First Name", section: "Patient Information", fieldType: "text", sortOrder: 1, aliases: ["first name"] },
  { id: "middleInitial", label: "Middle Initial", section: "Patient Information", fieldType: "text", sortOrder: 2, aliases: ["mi", "middle initial"] },
  { id: "dateOfBirth", label: "Date of Birth", section: "Patient Information", fieldType: "date", sortOrder: 3, aliases: ["dob", "date of birth", "birth date"] },
  { id: "sex", label: "Sex", section: "Patient Information", fieldType: "select", sortOrder: 4, aliases: ["sex", "gender"] },
  { id: "patientPhone", label: "Phone", section: "Patient Information", fieldType: "text", sortOrder: 5, aliases: ["phone", "telephone", "phone number"] },
  { id: "patientAddress", label: "Street Address", section: "Patient Information", fieldType: "text", sortOrder: 6, aliases: ["address", "street"] },
  // City / State / ZIP are three separate boxes on a real form, so they're
  // three separate fields — a reviewer can then fix just the ZIP without
  // retyping the whole line, and one engine misreading the state can't drag
  // a correctly-read city into a mismatch alongside it.
  { id: "patientCity", label: "City", section: "Patient Information", fieldType: "text", sortOrder: 7, aliases: ["city"] },
  { id: "patientState", label: "State", section: "Patient Information", fieldType: "text", sortOrder: 8, aliases: ["state"] },
  { id: "patientZip", label: "ZIP", section: "Patient Information", fieldType: "text", sortOrder: 9, aliases: ["zip", "zip code", "postal code"] },
  { id: "patientCounty", label: "County", section: "Patient Information", fieldType: "text", sortOrder: 10, aliases: ["county"] },
  { id: "patientEmail", label: "Email", section: "Patient Information", fieldType: "text", sortOrder: 11, aliases: ["email", "e-mail", "email address"] },
  // Race and ethnicity are printed as option rows rather than boxes to write in,
  // so the hint tells the extractor to report the SELECTED option and nothing
  // else — the alternative is the whole menu coming back as the value.
  {
    id: "race",
    label: "Race",
    section: "Patient Information",
    fieldType: "text",
    sortOrder: 12,
    aliases: ["race"],
    hint: "The single race OPTION that is ticked or circled, copied as written. Return null if none is marked — never return the whole list of options.",
  },
  {
    id: "ethnicity",
    label: "Ethnicity",
    section: "Patient Information",
    fieldType: "text",
    sortOrder: 13,
    aliases: ["ethnicity"],
    hint: "The single ethnicity OPTION that is ticked or circled (e.g. 'Hispanic or Latino'). Return null if none is marked — never return the whole list of options.",
  },

  // Insurance is NOT in this fixed list — a form can carry none, one, or
  // several policies (Primary / Secondary / Tertiary ...), each with its own
  // plan name, policy # and group #. It's extracted as a dynamic list of
  // entries and matched between engines by rank. See dynamicListConsensus.ts.

  // The ordering provider and the NPI have to come from the SAME PERSON, and
  // that is the whole reason both carry hints.
  //
  // Observed on a real upload: the name came back as "GRANT A CRAIG, MD" — the
  // "Usual Provider" on an EMR facesheet attached as page 2 — while the NPI came
  // from page 1, where it sits beside the ticked attending physician (a different
  // clinician entirely). Each value was individually plausible and cited to a real
  // place on a real page; together they described nobody. A claim built from that
  // names one provider and identifies another.
  //
  // These forms print a LIST of candidate physicians with a box beside each, and
  // exactly one is ticked. That tick is the answer. An attached facesheet also
  // names a usual, primary-care, referring or admitting provider, and none of those
  // is who ordered this test.
  {
    id: "orderingProvider",
    label: "Ordering Provider",
    section: "Provider Information",
    fieldType: "text",
    sortOrder: 20,
    aliases: ["ordering provider", "physician", "provider name"],
    hint:
      "The clinician who ORDERED this test — the one taking clinical responsibility for it. Forms label this " +
      "role differently: Ordering Provider, Ordering Physician, Physician, Practitioner, Provider, Attending, " +
      "or nothing but a signature line. Recognise it by the ROLE, not by one heading.\n\n" +
      "Where the requisition offers a LIST of clinicians each with its own checkbox, return the one whose box " +
      "is marked. Where it has a single name written or printed in an ordering/physician/practitioner field, " +
      "return that name — INCLUDING a name that appears only as a signature. Many forms carry nothing else, " +
      "and a signature is a valid answer rather than a missing one. Return null only when no such name " +
      "appears anywhere on the requisition.\n\n" +
      "Do not take the name from an ATTACHED page — an EMR facesheet, a hospital cover sheet, an insurance " +
      "printout — whatever it is labelled there. Those name the patient's usual, primary-care, referring or " +
      "admitting clinician, who is frequently not the one ordering this test. Copy the name as written, " +
      "keeping any credential printed with it (MD, NP, DO).",
  },
  // Kept as "npi" — the standard healthcare term (National Provider
  // Identifier). Spelling it out would make it LESS recognisable, not more.
  {
    id: "npi",
    label: "NPI",
    section: "Provider Information",
    fieldType: "text",
    sortOrder: 21,
    aliases: ["npi"],
    hint:
      "The 10-digit National Provider Identifier belonging to the SAME clinician you returned as the " +
      "ordering provider, wherever on the form it appears.\n\n" +
      "Where a form lists several clinicians each with their own NPI, only the one printed beside that " +
      "clinician's name is correct. Return null when the form has no NPI field at all — many do not — and " +
      "null rather than an NPI sitting beside a DIFFERENT name, because a name from one clinician paired " +
      "with an identifier from another describes nobody. A practice or laboratory NPI printed in the " +
      "letterhead is not the ordering provider's.",
  },
  {
    id: "providerEmail",
    label: "Provider Email",
    section: "Provider Information",
    fieldType: "text",
    sortOrder: 22,
    aliases: ["provider email", "physician email", "ordering provider email"],
    hint: "The ORDERING PROVIDER's email address. Not the patient's, and not the lab's or practice's general contact address.",
  },
  // Collection date and time are separate fields, not one combined value —
  // each engine reads them from separate boxes on the form, so keeping them
  // separate lets a reviewer resolve just the half that's actually disputed
  // instead of retyping both. Both are "date"-typed so each gets semantic
  // date/time comparison (see dateNormalize.ts).
  // ---- Specimen ---------------------------------------------------------
  //
  // Their own section rather than sitting under the provider, because they are
  // one block on the form and one object in the outbound order payload
  // (SpecimenInformation — see createOrderPayload.ts). A reviewer checking the
  // collection details now reads them together.
  { id: "collectionDate", label: "Collection Date", section: "Specimen", fieldType: "date", sortOrder: 30, aliases: ["collection date", "date collected", "date of collection"] },
  { id: "collectionTime", label: "Collection Time", section: "Specimen", fieldType: "date", sortOrder: 31, aliases: ["collection time", "time collected", "time of collection"] },
  // Who drew the specimen. Distinct from every provider field above it, and the
  // hint says so: this box holds a phlebotomist or nurse, often initials or a
  // first name and a surname initial, and it is NOT the ordering or authorizing
  // provider printed elsewhere on the same form.
  {
    id: "collectedBy",
    label: "Collected By",
    section: "Specimen",
    fieldType: "text",
    sortOrder: 32,
    aliases: ["collected by", "collector", "drawn by", "phlebotomist", "specimen collected by"],
    hint:
      "Who COLLECTED THE SPECIMEN. Labelled Collected By, Collector, Collector Name, Drawn By or " +
      "Phlebotomist depending on the form, and often initials or a first name with a surname initial.\n\n" +
      "WHERE THE FORM HAS ONLY ONE SUCH BOX, whatever it is called, the value goes HERE and collectorName " +
      "is null. Use collectorName only where the form genuinely has two separate boxes. This is never the " +
      "ordering provider, the authorising provider, or a physician named in the letterhead; if no collector " +
      "is recorded, return null rather than falling back to a provider name.",
  },

  {
    id: "collectorName",
    label: "Collector Name",
    section: "Specimen",
    fieldType: "text",
    sortOrder: 33,
    aliases: ["collector name", "name of collector"],
    hint:
      "Used ONLY where the form carries TWO distinct collector boxes — for instance an initials box and a " +
      "separate full-name box. This holds the full name.\n\n" +
      "Where the form has a single collector box under any label, this is null and the value belongs in " +
      "collectedBy. Returning the same person in both fields is always wrong.",
  },
  {
    id: "specimenType",
    label: "Specimen Type",
    section: "Specimen",
    fieldType: "text",
    sortOrder: 34,
    aliases: ["specimen type", "specimen source", "source tube", "specimen source tube", "sample type"],
    // Was one field covering both the sample and the body site, and it collapsed
    // the two together: on a real form it returned "Wound/Infection w/ ABX, Site:
    // (R) great toe" — a TEST PANEL NAME, a label, and a site in one value. The
    // hint now names what it must not be, because the panel checkbox sits
    // directly above the site box on these layouts.
    hint:
      "WHAT was collected — the sample or tube type, copied as written. Examples only, not a list to " +
      "choose from: 'Stool Eswab', 'EDTA/Whole Blood', 'nail clipping', 'urine', 'oral fluid'. Some " +
      "forms present this as a set of checkboxes and some as a written line; take whichever the form uses. " +
      "NOT the body site (that is specimenSite) and NOT the name of a test or panel, even when the two are " +
      "printed on the same line. Return null if the form does not say what kind of sample it is.",
  },
  {
    id: "specimenSite",
    label: "Specimen Site",
    section: "Specimen",
    fieldType: "text",
    sortOrder: 35,
    aliases: ["specimen site", "swab location", "wound site", "site", "nail site", "collection site"],
    hint:
      "WHERE on the body the specimen was taken from, copied as written. Examples only: '(R) Plantar " +
      "foot', '(R) great toe', 'left lower leg', 'Abdominal'. Take the site itself — not the box's own " +
      "label (Site, Wound Site, Swab Location, Specimen Source), and not a test panel printed beside it. " +
      "Return null where the form records no site; many specimen types do not have one.",
  },
  {
    id: "orderPriority",
    label: "Order Priority",
    section: "Specimen",
    fieldType: "select",
    sortOrder: 36,
    aliases: ["order priority", "priority", "routine", "urgency"],
    hint: "Routine / Urgent / STAT, as marked. Null when the form does not say.",
  },
  {
    id: "statOrder",
    label: "STAT Order",
    section: "Specimen",
    fieldType: "select",
    sortOrder: 37,
    aliases: ["stat", "stat order"],
    hint: "Yes or No, from a STAT checkbox or written answer. Null when the form has no such box.",
  },
  {
    id: "pregnant",
    label: "Pregnant",
    section: "Specimen",
    fieldType: "select",
    sortOrder: 38,
    aliases: ["pregnant", "pregnancy"],
    hint: "Yes or No, taken from whichever box is ticked. Null when neither is.",
  },
  // Two values the CE order API sends (ceOrderPayload.ts). Most forms have
  // neither, so the facility's defaults are sent; these rows exist only on a
  // form that actually carries the box — see OPTIONAL_IF_ABSENT in
  // reductoExtraction.ts, which skips the row when nothing was read.
  {
    id: "venipuncture",
    label: "Venipuncture",
    section: "Specimen",
    fieldType: "select",
    sortOrder: 39,
    aliases: ["venipuncture", "venipuncture performed", "blood draw"],
    hint: "Yes or No, from a Venipuncture box or written answer. Null when the form has no such box.",
  },
  {
    id: "collectionType",
    label: "Specimen Collection",
    section: "Specimen",
    fieldType: "select",
    sortOrder: 40,
    aliases: ["specimen collection", "collection type", "collected by facility", "lab collection", "pickup needed"],
    hint:
      "Who collects the specimen, as marked: collected by the facility, collected by the facility with a " +
      "pickup needed, or a lab collection request. Null when the form has no such choice.",
  },
  // NO accessionNumber field, deliberately.
  //
  // It used to be extracted from the barcode area of the form. It is not any
  // more: the accession is the LAB's — it assigns one when it accepts the order
  // and returns it, and that is what goes out as AccessionNo on an update. See
  // the accession block in createOrderPayload.ts.
  //
  // Asking an extractor for it was the wrong shape of question. A barcode is the
  // one thing on these forms that OCR has no business guessing at: a single
  // misread character produces a well-formed identifier belonging to a DIFFERENT
  // specimen, which is undetectable downstream and worse than no value at all.
  // Reading it also could not be relied on — plenty of requisitions arrive with
  // the barcode area blank, faxed away or covered — so the value had a fallback
  // to the generated number regardless, meaning two orders could carry accessions
  // of two different kinds. Generating it always makes the identifier one thing.
  {
    id: "billingType",
    label: "Bill To",
    section: "Insurance",
    fieldType: "select",
    sortOrder: 40,
    aliases: ["bill to", "billing", "client bill", "self pay", "payer type"],
    hint:
      "How the order is to be billed, taken from the marked option in the billing section and COPIED AS " +
      "WRITTEN. Labs word these differently — Insurance, Commercial, Client Bill, Bill Client, Self Pay, " +
      "Patient, Medicare, Medicaid, PIP, Workers Comp are all seen — so return the form's own words rather " +
      "than mapping them onto a fixed list. Return null if no option is marked.",
  },

  // Diagnosis Codes is NOT in this fixed list — a document can carry any
  // number of ICD-10 codes (zero, one, many), so it's extracted as a dynamic
  // list and matched by code rather than by a fixed dx1/dx2 slot. See
  // diagnosisConsensus.ts.
];

export interface DiagnosisEntry {
  code: string | null;
  description: string | null;
  confidence: number | null;
  /**
   * Where this row was read from, when the extractor says.
   *
   * Optional because most engines don't: the Azure pipeline has no equivalent,
   * and Reducto and Unsiloed cite the POLICY or the PANEL rather than each row
   * inside it. LandingAI grounds every leaf of an array separately, so on that
   * pipeline a diagnosis or test row can be pointed at on the page like any
   * fixed field — which is the only reason these sections can highlight at all.
   */
  citation?: Citation | null;
}

/**
 * One medication the patient is recorded as taking.
 *
 * NOT an order. A toxicology requisition prints the practice's medication list with
 * a checkbox beside each, and the ticked ones are what the patient is PRESCRIBED —
 * the lab needs them to interpret the result, because a positive for a prescribed
 * drug means compliance while the same positive unprescribed means something else
 * entirely. Filed in its own section for that reason: read as tests they would
 * become fabricated orders, and dropped they take the meaning of the result with
 * them.
 *
 * Absent is a normal answer. Most requisitions carry no medication list at all, and
 * a form that prints one usually has nothing ticked — see the schema description in
 * engines/requisitionSpec.ts, which says so in as many words.
 */
export interface MedicationEntry {
  /** The drug name as printed or written, e.g. "Alprazolam". */
  name: string | null;
  /** Dose/frequency where the form has a box for it; usually absent. */
  dose: string | null;
  confidence: number | null;
  /** Where this row was read from, when the extractor says. See TestEntry. */
  citation?: Citation | null;
}

/**
 * One allergy recorded for the patient, as written ("Penicillin", "NKDA").
 * Context for the lab like MedicationEntry, not an order; absent is normal.
 */
export interface AllergyEntry {
  name: string | null;
  confidence: number | null;
  citation?: Citation | null;
}

export interface TestEntry {
  name: string | null;
  confidence: number | null;
  /** The form heading it was printed under — a panel hint (EngineReading.panel). */
  panel?: string | null;
  /**
   * Where this row was read from, when the extractor says.
   *
   * Optional because most engines don't: the Azure pipeline has no equivalent,
   * and Reducto and Unsiloed cite the POLICY or the PANEL rather than each row
   * inside it. LandingAI grounds every leaf of an array separately, so on that
   * pipeline a diagnosis or test row can be pointed at on the page like any
   * fixed field — which is the only reason these sections can highlight at all.
   */
  citation?: Citation | null;
}

/**
 * One insurance policy on the form. Unlike a diagnosis or a test — which are
 * a single value each — an insurance is a GROUP of related values, repeated
 * per rank (Primary, Secondary, Tertiary...). Each sub-value becomes its own
 * review field so a reviewer can correct just the policy number without
 * retyping the plan name.
 */
export interface InsuranceEntry {
  /** "Primary", "Secondary", ... as written on the form; null if unlabelled. */
  rank: string | null;
  /**
   * The CARRIER — "Blue Cross Blue Shield of Texas", "MEDICARE A&B".
   *
   * Optional because the Azure pipeline has no equivalent: its schema asks for
   * one plan name and gets one. The single-engine schema splits carrier from
   * product, so only those three pipelines populate this.
   *
   * This is what the lab wants as InsuranceProviderName — see
   * createOrderPayload.ts, which reads it in preference to planName.
   */
  payerName?: string | null;
  /** The PRODUCT or network — "PPO", "Gold Advantage", "Medicaid Managed Care". */
  planName: string | null;
  policyNumber: string | null;
  groupNumber: string | null;
  /**
   * Prior authorization / referral / approval number.
   *
   * Captured for the reviewer only. The createorder payload has no key for it,
   * so it is not transmitted — see createOrderPayload.ts. Optional for the same
   * reason as payerName.
   */
  priorAuthNumber?: string | null;
  /**
   * The subscriber (policyholder) block.
   *
   * Separate from the patient's own demographics because they are frequently
   * NOT the same person — a child on a parent's policy, a spouse as
   * policyholder — and a claim is rejected when the subscriber is filled in
   * from the patient by default. `policyNumber` above is the member /
   * subscriber ID; these are everything else the primary and secondary blocks
   * on a face sheet carry.
   */
  subscriberName: string | null;
  subscriberDob: string | null;
  /** Self / Spouse / Parent / Other, as the form labels it. */
  subscriberRelationship: string | null;
  /** The plan's own telephone number, for eligibility checks. */
  planPhone: string | null;
  confidence: number | null;
  /**
   * Where this row was read from, when the extractor says.
   *
   * Optional because most engines don't: the Azure pipeline has no equivalent,
   * and Reducto and Unsiloed cite the POLICY or the PANEL rather than each row
   * inside it. LandingAI grounds every leaf of an array separately, so on that
   * pipeline a diagnosis or test row can be pointed at on the page like any
   * fixed field — which is the only reason these sections can highlight at all.
   *
   * For an insurance policy this is the POLICY-WIDE box — the union of its
   * leaves — kept as a fallback. Prefer `fieldCitations` below.
   */
  citation?: Citation | null;
  /**
   * Per-sub-value citations, keyed by the sub-value each one grounds.
   *
   * A policy's values sit on different lines of its block, so ONE citation for
   * the whole policy is a box drawn around all of them — on a real requisition
   * that covered the entire insurance section, and the same box was handed to
   * all seven sub-fields. A reviewer checking a policy number was pointed at a
   * third of the page.
   *
   * Grounding each leaf on its own is what makes a highlight mean "this value is
   * HERE". The policy-wide box survives in `citation` for rows whose own leaf
   * carried no grounding.
   */
  fieldCitations?: Partial<
    Record<
      | "rank"
      | "payerName"
      | "planName"
      | "policyNumber"
      | "groupNumber"
      | "priorAuthNumber"
      | "subscriberName"
      | "subscriberDob"
      | "subscriberRelationship"
      | "planPhone",
      Citation | null
    >
  >;
}

export interface CanonicalTest {
  id: string;
  code: string;
  name: string;
  /** Lowercased fragments to match against text near a Document Intelligence selection mark. */
  aliases: string[];
}

/** All 16 canonical text/date/select fields go through real 2-engine
 * extraction (see engines/). Diagnosis Codes and Tests Ordered are NOT in
 * this fixed list — real documents carry wildly different sets of tests and
 * diagnoses (a metabolic-panel requisition vs. a wound-care PCR panel share
 * almost nothing), so both are extracted as dynamic, checked-only lists and
 * matched between engines by code/name rather than by a fixed slot. See
 * dynamicListConsensus.ts. */
export const EXTRACTED_FIELDS: CanonicalField[] = CANONICAL_FIELDS;

/**
 * The one field the single-engine schema asks for that CANONICAL_FIELDS does not.
 *
 * Deliberately NOT added to CANONICAL_FIELDS. That list is also the Azure
 * pipeline's field set, and adding an entry there would silently change what
 * three other engines are asked for.
 *
 * Worth knowing what this is: an MRN / chart / account number is the same class
 * of value as the barcode accession this system deliberately stopped extracting
 * (see the note above billingType) — one misread character yields a well-formed
 * identifier belonging to a DIFFERENT patient, which nothing downstream can
 * detect. It is captured because the schema asks for it; it should not be
 * treated as an identifier anything is keyed on.
 */
const PATIENT_ID_FIELD: CanonicalField = {
  id: "patientId",
  label: "Patient ID",
  section: "Patient Information",
  fieldType: "text",
  sortOrder: 12,
  aliases: ["patient id", "mrn", "chart number", "account number", "medical record number"],
};

/**
 * The specimen identifier printed under the barcode on the collection sticker.
 *
 * NEW, and it reopens something that was deliberately closed. The note above
 * billingType records why the barcode accession stopped being extracted: a
 * barcode is the one thing on these forms OCR has no business guessing at,
 * because a single misread character produces a WELL-FORMED identifier
 * belonging to a different specimen, and nothing downstream can detect that. A
 * wrong accession is not a blank field — it is this patient's result filed
 * against another patient's specimen.
 *
 * Added on request anyway, and the risk is real rather than theoretical, so two
 * things about how it is asked for matter:
 *
 *   - the description tells the extractor to transcribe the PRINTED characters
 *     and not to decode the barcode. A model asked to read a barcode will
 *     produce something plausible.
 *   - it does not replace the generated accession. That number is still what
 *     the system keys on, so a misread here is a wrong value on a review row,
 *     not a mis-keyed record.
 *
 * It is worth checking every one of these against the sticker for the first
 * batch. Confidence and citation on this row tell you whether the extractor
 * even found the sticker; they cannot tell you it read it correctly.
 */
const SPECIMEN_ID_FIELD: CanonicalField = {
  id: "specimenId",
  label: "Specimen ID",
  section: "Specimen",
  fieldType: "text",
  sortOrder: 29,
  aliases: ["specimen id", "specimen number", "accession", "accession number", "sample id", "barcode"],
};

function canonicalField(id: string): CanonicalField {
  const found = CANONICAL_FIELDS.find((f) => f.id === id);
  // Throws at module load rather than yielding undefined at extraction time: a
  // typo here would otherwise present as one silently missing review field.
  if (!found) throw new Error(`SINGLE_ENGINE_FIELDS references an unknown canonical field: ${id}`);
  return found;
}

/**
 * The fixed fields the single-engine pipelines (Reducto, LandingAI, Unsiloed)
 * extract — a SUBSET of CANONICAL_FIELDS plus a patient id.
 *
 * Separate from EXTRACTED_FIELDS because the two pipelines no longer ask the
 * same question. The single-engine schema in engines/requisitionSpec.ts was
 * replaced wholesale with an externally-supplied one that carries no provider,
 * specimen or billing section; the Azure pipeline still asks for all 27 fields.
 *
 * The fields that are NOT here, and are therefore not extracted on these three
 * pipelines:
 *
 *   patientCounty  race  ethnicity  providerEmail
 *   collectorName  orderPriority  statOrder  pregnant
 *   billingType
 *
 * `billingType` is the one of those that still feeds the outbound createOrder
 * payload: with no billing box read, BillingInformation[].InsuranceType is
 * defaulted (to "Insurance" where a policy exists, "Client Bill" where none
 * does) and the default is recorded in `finalPayload.createOrderMissing` on
 * every approval. Everything else the payload needs is back.
 *
 * `collectorName` is deliberately absent rather than forgotten: it exists only
 * for forms carrying TWO collector boxes, and `collectedBy` is documented to
 * take the value wherever there is one box under any label. Add it only if a
 * real form turns up with both.
 *
 * The order of this list is the order of the review workspace; sortOrder comes
 * from each field's canonical entry, so it matches the Azure workspace for
 * every field the two still share.
 */
export const SINGLE_ENGINE_FIELDS: CanonicalField[] = [
  canonicalField("requisitionType"),
  canonicalField("lastName"),
  canonicalField("firstName"),
  canonicalField("middleInitial"),
  canonicalField("dateOfBirth"),
  canonicalField("sex"),
  canonicalField("patientPhone"),
  canonicalField("patientAddress"),
  canonicalField("patientCity"),
  canonicalField("patientState"),
  canonicalField("patientZip"),
  canonicalField("patientEmail"),
  PATIENT_ID_FIELD,
  // ---- Provider and specimen, added back after the schema replacement -----
  //
  // These were among the 16 the supplied schema dropped, and they are back by
  // request. Reusing the CANONICAL_FIELDS entries rather than redeclaring them
  // keeps their labels, sort orders and section names identical to the Azure
  // workspace, so the two pipelines still render the same form.
  canonicalField("orderingProvider"),
  canonicalField("npi"),
  SPECIMEN_ID_FIELD,
  canonicalField("collectionDate"),
  canonicalField("collectionTime"),
  canonicalField("collectedBy"),
  canonicalField("specimenType"),
  canonicalField("specimenSite"),
  canonicalField("venipuncture"),
  canonicalField("collectionType"),
];

/** Used only by the synthetic demo-data generator (demoImage.ts/demoSeed.ts)
 * for its own fixed fictional scenario — NOT used by the real extraction
 * pipeline, which treats tests as a dynamic list (see TestEntry above). */
export const CANONICAL_TESTS: CanonicalTest[] = [
  { id: "cmp", code: "80053", name: "Comprehensive Metabolic Panel", aliases: ["80053", "comprehensive metabolic panel", "cmp"] },
  { id: "hba1c", code: "83036", name: "Hemoglobin A1c", aliases: ["83036", "hemoglobin a1c", "hba1c", "a1c"] },
  { id: "lipid", code: "80061", name: "Lipid Panel", aliases: ["80061", "lipid panel"] },
  { id: "tsh", code: "84443", name: "TSH", aliases: ["84443", "tsh", "thyroid"] },
  { id: "ua", code: "81003", name: "Urinalysis, automated", aliases: ["81003", "urinalysis"] },
];

export function normalizeLabel(s: string): string {
  return s.toLowerCase().replace(/[:#]/g, "").replace(/\s+/g, " ").trim();
}
