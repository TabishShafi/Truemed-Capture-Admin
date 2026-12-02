// Self-check for date/time capture across the formats requisitions actually
// carry. Run: npx tsx scripts/check-date-time.ts
//
// Written for the real failure in the 2026-08-24 screenshot: a collector wrote
// "14:00" in 24-hour form on a form printing AM/PM, Reducto transcribed
// "14:00 PM", and the validator rejected a perfectly coherent time.

import assert from "node:assert";
import { validateFieldValue } from "../src/lib/validators";
import { formatDateTimeForDisplay, normalizeDateTimeValue, pickerValue, fromPickerValue } from "../src/lib/dateNormalize";

// ---- 24-hour time beside the form's AM/PM ---------------------------------
assert(validateFieldValue("collectionTime", "14:00 PM").valid, "24h + agreeing PM mark is valid");
assert(validateFieldValue("collectionTime", "14:00PM").valid, "compact 24h+PM is valid");
assert(validateFieldValue("collectionTime", "0:30 AM").valid, "00:30 + agreeing AM mark is valid");
const conflict = validateFieldValue("collectionTime", "14:00 AM");
assert(!conflict.valid && /contradicts/.test(conflict.reason ?? ""), "24h vs AM mark is a named conflict");

// ---- the printed AM/PM menu surviving transcription -----------------------
assert(validateFieldValue("collectionTime", "14:00 AM/PM").valid, "literal menu pair is stripped");
assert(validateFieldValue("collectionTime", "14 : 00 AM/[x] PM").valid, "ticked box beside menu");

// ---- formats that already worked must keep working ------------------------
assert(validateFieldValue("collectionTime", "2:00 pm").valid);
assert(validateFieldValue("collectionTime", "9:00 [x] AM [ ] PM").valid);
assert(!validateFieldValue("collectionTime", "9:00 [ ] AM [ ] PM").valid, "unsettled ticks still flag");
assert(validateFieldValue("collectionTime", "0930").valid, "military time");
assert(validateFieldValue("collectionTime", "930").valid, "3-digit military time");
assert(!validateFieldValue("collectionTime", "2460").valid, "3/4-digit form still checks range");

// ---- ICD-10 shapes with alphanumeric characters ----------------------------
for (const code of ["T36.0X5A", "M1A.0", "O9A.1", "S91.201A cellulitis", "L03.116"]) {
  assert(validateFieldValue("Diagnosis 1", code).valid, `${code} accepted`);
}
assert(!validateFieldValue("Diagnosis 2", "cellulitis").valid, "description alone rejected");
assert(!validateFieldValue("Diagnosis 2", "12.3").valid, "no letter rejected");
assert(!validateFieldValue("collectionTime", "25:00").valid);
assert(!validateFieldValue("collectionTime", "2.000").valid, "OCR garbage still rejected");

// ---- display: what the reviewer sees for the screenshot case --------------
assert.strictEqual(formatDateTimeForDisplay("14:00 PM", true), "2:00 PM");
assert.strictEqual(formatDateTimeForDisplay("0930", true), "9:30 AM");

// ---- dates in the formats forms actually carry ----------------------------
assert(validateFieldValue("collectionDate", "5/17/24").valid);
assert(validateFieldValue("collectionDate", "May 17, 2024").valid, "named month accepted");
assert(validateFieldValue("collectionDate", "17/05/2024").valid, "unambiguous day-first accepted");
assert(!validateFieldValue("collectionDate", "13/13/2024").valid, "impossible date still rejected");
assert(validateFieldValue("dateOfBirth", "Dec. 11, 1941").valid);
assert(validateFieldValue("dateOfBirth", "5-14.83").valid);
assert(!validateFieldValue("dateOfBirth", "2/30/1990").valid, "Feb 30 rejected");

// day-first and US order normalize to the same comparison key
assert.strictEqual(normalizeDateTimeValue("17/05/2024"), normalizeDateTimeValue("5/17/2024"));

console.log("check-date-time: all assertions passed");

// The review screen's pickers: written value in, ISO out, and back.
assert.strictEqual(pickerValue("date", "5-14-83"), "1983-05-14");
assert.strictEqual(pickerValue("date", "May 17, 2024"), "2024-05-17");
assert.strictEqual(pickerValue("date", "REDACTED"), "");
assert.strictEqual(pickerValue("time", "2:00 PM"), "14:00");
assert.strictEqual(fromPickerValue("date", "1983-05-14"), "05/14/1983");
assert.strictEqual(fromPickerValue("time", "14:00"), "14:00");
assert.strictEqual(fromPickerValue("date", ""), "");
console.log("check-date-time: pickers OK");
