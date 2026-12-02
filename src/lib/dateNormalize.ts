// Date/time values are the one field type where two engines routinely write
// the SAME fact in visibly different ways — "05/14/1983" vs "5-14.83" is one
// date, not two — and where OCR noise clings to the value ("2:00p" read as
// "2.000"). Comparing those as raw strings forces a human review over pure
// formatting. So date-typed fields are parsed into their actual components
// and compared semantically instead.
//
// This only ever affects COMPARISON. Each engine's stored/displayed value
// stays exactly as it read it off the document — the reviewer should always
// see what was really written, not a reformatted version of it.

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

export interface TimeParts {
  hour: number; // 24-hour
  minute: number;
}

// Full names and the standard abbreviations, matched exactly. The previous
// slice(0, 3) lookup read any word beginning "mar"/"may"/"dec" as a month.
const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

// Numeric date: 5/14/83, 05-14-1983, 5.14.83, or ISO-ish 1983-05-14.
const NUMERIC_DATE_RE = /(\d{1,4})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,4})/;
// Month-name date: "Dec. 11, 1941", "December 11 1941".
const NAMED_DATE_RE = /([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*,?\s+(\d{2,4})/;
// Day-first month-name date: "15-Mar-1990", "15 March 1990".
const DAY_FIRST_NAMED_RE = /(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{2,4})/;

/**
 * Two-digit years are genuinely ambiguous, so this uses a fixed pivot:
 * 00–30 → 2000s, 31–99 → 1900s. That reads a birth year of "83" as 1983 and
 * a collection date of "26" as 2026 — the two cases this system actually
 * sees. A patient born in 2029 would be misread, which is why this is only
 * ever used for comparison, never to rewrite the stored value.
 */
function expandTwoDigitYear(year: number): number {
  return year <= 30 ? 2000 + year : 1900 + year;
}

function validDate(parts: DateParts): DateParts | null {
  const { year, month, day } = parts;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  if (year < 1900 || year > 2100) return null;
  return parts;
}

/**
 * Finds the first date in a string; returns its parts plus the matched text (so
 * a caller can exclude it before looking for a time). `twoDigitYear` says the
 * year went through the pivot above, for a caller that knows better than it.
 */
export function findDate(s: string): { parts: DateParts; matched: string; index: number; twoDigitYear: boolean } | null {
  // "Dec. 11, 1941" and "15-Mar-1990": the month word decides the order.
  for (const [re, monthGroup, dayGroup] of [[NAMED_DATE_RE, 1, 2], [DAY_FIRST_NAMED_RE, 2, 1]] as const) {
    const named = s.match(re);
    if (!named || named.index === undefined) continue;
    const month = MONTH_NAMES[named[monthGroup].toLowerCase()];
    if (!month) continue;
    const rawYear = parseInt(named[3], 10);
    const twoDigitYear = named[3].length <= 2;
    const parts = validDate({
      year: twoDigitYear ? expandTwoDigitYear(rawYear) : rawYear,
      month,
      day: parseInt(named[dayGroup], 10),
    });
    if (parts) return { parts, matched: named[0], index: named.index, twoDigitYear };
  }

  const numeric = s.match(NUMERIC_DATE_RE);
  if (numeric && numeric.index !== undefined) {
    const a = parseInt(numeric[1], 10);
    const b = parseInt(numeric[2], 10);
    const c = parseInt(numeric[3], 10);
    // A 4-digit leading component means ISO order (YYYY-MM-DD); otherwise
    // assume US M/D/Y, which is what these lab forms use.
    const twoDigitYear = numeric[1].length !== 4 && numeric[3].length <= 2;
    const year = numeric[3].length <= 2 ? expandTwoDigitYear(c) : c;
    const parts =
      numeric[1].length === 4
        ? validDate({ year: a, month: b, day: c })
        : validDate({ year, month: a, day: b }) ??
          // Day-first, accepted ONLY when unambiguous: a leading component
          // over 12 cannot be a month, so "17/05/2024" is 17 May and nothing
          // else. An ambiguous "05/06" stays M/D — the US order these forms
          // use — because guessing both ways would make two engines "agree"
          // across different dates.
          (a > 12 ? validDate({ year, month: b, day: a }) : null);
    if (parts) return { parts, matched: numeric[0], index: numeric.index, twoDigitYear };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Checkbox markup inside a value
// ---------------------------------------------------------------------------
//
// A collection time on these forms is not written as a time. The form prints
//
//     TIME COLLECTED: ______   [ ] AM   [ ] PM
//
// so an extractor that transcribes the row faithfully returns the whole row —
// "9:00 [x] AM [ ] PM". Every parser below rejected that, and the reviewer was
// shown `LandingAI read "9:00 [x] AM" — not a valid time` for a field the
// extractor had in fact read correctly, boxes and all.
//
// Deleting the boxes is not the fix. "9:00 AM PM" is not a time either, and on
// the form where PM is the ticked box it would quietly put a collection time
// twelve hours out on the wire with nothing on screen to show it. The tick is
// the ONLY thing on the page that says which half of the clock this is, so it
// is READ: the ticked meridiem is kept, the unticked one is dropped, and a row
// where nothing is ticked or both are is reported as unsettled rather than
// guessed.
//
// The token set is deliberately a small copy of the one in selectionMarks.ts
// rather than a shared import: that module reads Document Intelligence geometry
// and is server-only, while this one runs in the reviewer's browser.

/** A checkbox as a parse writes it, ticked or not. */
const MARK_TOKEN = /\[\s*[xX\u2713\u2714]?\s*\]|[\u2612\u2611\u2610\u25A1]/g;
/** ...and the subset of those that mean ticked. */
const TICKED_TOKEN = /\[\s*[xX\u2713\u2714]\s*\]|[\u2612\u2611]/;
/** An AM/PM label sitting immediately after a box: "AM", "A.M.", "p.m.", "P". */
const MERIDIEM_LABEL = /^\s*([ap])\.?\s*(m\.?)?(?![a-z])/i;

export interface MarkReading {
  /** The value with the boxes removed and only a ticked meridiem left in place. */
  text: string;
  /** How many AM/PM boxes were printed beside the value; 0 on a plain value. */
  meridiemOptions: number;
  /** How many of those are ticked. */
  tickedMeridiems: number;
  /** Which meridiem the ticks settle on, or null when they don't settle it. */
  meridiem: "AM" | "PM" | null;
}

const NO_MARKS = { meridiemOptions: 0, tickedMeridiems: 0, meridiem: null } as const;

/**
 * Reads the checkbox markup out of a transcribed value.
 *
 * A label is taken from the RIGHT of a box only — the same rule as
 * selectionMarks.ts and for the same reason: forms put the box before its label
 * essentially always, and a leftward match lets a box claim the end of whatever
 * came before it.
 */
export function readSelectionMarks(raw: string): MarkReading {
  const s = String(raw);
  const tokens = [...s.matchAll(MARK_TOKEN)];
  if (tokens.length === 0) return { text: s, ...NO_MARKS };

  const options: Array<{ meridiem: "AM" | "PM"; ticked: boolean }> = [];
  let out = "";
  let cursor = 0;

  for (const token of tokens) {
    const start = token.index ?? 0;
    const end = start + token[0].length;
    const ticked = TICKED_TOKEN.test(token[0]);
    const label = s.slice(end).match(MERIDIEM_LABEL);

    out += s.slice(cursor, start);
    if (label) {
      const meridiem = label[1].toLowerCase() === "a" ? "AM" : "PM";
      options.push({ meridiem, ticked });
      // Only the ticked option survives. The alternative it was printed
      // against is the form's wording, not this patient's collection time.
      if (ticked) out += ` ${meridiem}`;
      cursor = end + label[0].length;
    } else {
      // A box with nothing recognisable beside it carries nothing here.
      cursor = end;
    }
  }
  out += s.slice(cursor);

  const ticked = options.filter((o) => o.ticked);
  const distinct = new Set(ticked.map((o) => o.meridiem));
  return {
    text: out.replace(/\s+/g, " ").trim(),
    meridiemOptions: options.length,
    tickedMeridiems: ticked.length,
    meridiem: distinct.size === 1 ? [...distinct][0] : null,
  };
}

/** Parses a clock time, honouring an am/pm marker if one follows it. */
// ---- The review screen's date/time pickers -----------------------------------
// The stored value keeps the written style the validators and the payload read
// ("05/14/1983", "14:30"); the native picker wants ISO and gives ISO back.

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A written value as the picker's value: "5-14-83" → "1983-05-14", "2:00 PM" → "14:00"; "" when unreadable. */
export function pickerValue(kind: "date" | "time", text: string): string {
  if (kind === "time") {
    const t = parseTime(text);
    return t ? `${pad2(t.hour)}:${pad2(t.minute)}` : "";
  }
  const d = findDate(text)?.parts;
  return d ? `${d.year}-${pad2(d.month)}-${pad2(d.day)}` : "";
}

/** The picker's value written the way a form does: "1983-05-14" → "05/14/1983"; a time stays "14:00". */
export function fromPickerValue(kind: "date" | "time", value: string): string {
  if (!value || kind === "time") return value;
  const [y, m, d] = value.split("-");
  return `${m}/${d}/${y}`;
}

export function parseTime(s: string): TimeParts | null {
  const m = s.match(/(\d{1,2})\s*[:.]\s*(\d{2})/);
  if (!m || m.index === undefined) return null;

  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  if (hour > 23 || minute > 59) return null;

  const after = s.slice(m.index + m[0].length);
  const meridiem = after.match(/^\s*([ap])/i);
  if (meridiem) {
    const isPM = meridiem[1].toLowerCase() === "p";
    if (isPM && hour < 12) hour += 12;
    if (!isPM && hour === 12) hour = 0;
  }

  return { hour, minute };
}

/**
 * A time written without a separator: "1106", "0930", "930".
 *
 * Deliberately NOT folded into parseTime. That function scans for a time
 * ANYWHERE inside a longer string, so accepting bare digits there would make
 * it read a year as a clock — "2026" is a perfectly valid 20:26 — and quietly
 * turn collection dates into times. This only ever runs on a value that is
 * digits and nothing else, and only for a field known to hold a time.
 */
export function parseMilitaryTime(raw: string): TimeParts | null {
  const digits = String(raw).trim().replace(/\s+/g, "");
  if (!/^\d{3,4}$/.test(digits)) return null;

  const hour = parseInt(digits.slice(0, digits.length - 2), 10);
  const minute = parseInt(digits.slice(-2), 10);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/**
 * parseTime, but first resolving any AM/PM checkbox markup via
 * readSelectionMarks. Returns null — rather than a guess — when a checkbox
 * pair is present and doesn't settle which meridiem applies.
 *
 * This is the one seam both time-parsing entry points (normalizeTimeValue,
 * and normalizeDateTimeValue's time half) share, which matters because
 * formatDateTimeForDisplay falls back from the first to the second: fixing
 * only normalizeTimeValue left normalizeDateTimeValue as an unguarded path
 * back to the same silent-AM guess on an unsettled tick.
 */
function parseTimeHonoringMarks(s: string): TimeParts | null {
  const marks = readSelectionMarks(s);
  if (marks.meridiemOptions > 0 && marks.meridiem === null) return null;
  return parseTime(marks.meridiemOptions > 0 ? marks.text : s);
}

/**
 * A time value in any of the forms a requisition actually carries: "2:00p",
 * "2:00 pm", "14:00", "1106". Returns "HH:MM", or null if it isn't a time.
 *
 * Scoped to time fields by its callers, which is what makes the bare-digits
 * case safe to accept.
 */
export function normalizeTimeValue(raw: string): string | null {
  const marks = readSelectionMarks(String(raw));
  // A checkbox pair present but not settled (see readSelectionMarks) rules out
  // BOTH parsers below, not just the clock one — it means the tick was refused,
  // not that this is secretly a bare-digits military time.
  if (marks.meridiemOptions > 0 && marks.meridiem === null) return null;
  const source = marks.meridiemOptions > 0 ? marks.text : String(raw);

  const clock = parseTime(source);
  if (clock) return `${pad(clock.hour)}:${pad(clock.minute)}`;

  // A settled tick beside a run-together time ("0900 [x] AM") leaves the
  // meridiem word appended in `source`; a 24-hour military time doesn't need
  // it, and the word would otherwise fail the bare-digits check below.
  const military = parseMilitaryTime(source.replace(/\s*(am|pm)\s*$/i, ""));
  if (military) return `${pad(military.hour)}:${pad(military.minute)}`;

  return null;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Canonical form of a date and/or time value, for comparison only. Returns
 * null when nothing date-like is present, so the caller can fall back to
 * plain string comparison rather than treating two unparseable values as
 * equal.
 */
export function normalizeDateTimeValue(raw: string): string | null {
  const s = String(raw).trim();
  if (!s) return null;

  const date = findDate(s);

  // The date text must be removed before looking for a time — a date written
  // with a dot separator ("5-14.83") would otherwise itself parse as a clock
  // time of 14:83.
  const remainder = date ? `${s.slice(0, date.index)} ${s.slice(date.index + date.matched.length)}` : s;
  // Mark-aware for the same reason normalizeTimeValue is: this function is
  // formatDateTimeForDisplay's fallback when normalizeTimeValue declines an
  // unsettled AM/PM tick, so an unguarded parseTime here would hand back the
  // exact silent guess the caller just refused to make.
  const time = parseTimeHonoringMarks(remainder);

  if (!date && !time) return null;

  const out: string[] = [];
  if (date) out.push(`${date.parts.year}-${pad(date.parts.month)}-${pad(date.parts.day)}`);
  if (time) out.push(`${pad(time.hour)}:${pad(time.minute)}`);
  return out.join(" ");
}

/**
 * A date/time value rendered the way a person writes one.
 *
 * The engines transcribe exactly what is printed, which is right for accuracy
 * and wrong for display: "2:00p" is what the form says, but it isn't a time
 * anyone would type into a system, and three engines reading the same clock
 * produce three spellings of it ("2:00p", "2:00 pm", "2.000"). Consensus picks
 * a WINNER among those spellings; it has no notion of a canonical one.
 *
 * So the comparison key — which already understands that all three mean the
 * same instant — is turned back into a readable string. Returns null when the
 * value doesn't parse, and the raw text is shown unchanged.
 */
export function formatDateTimeForDisplay(raw: string, isTimeField = false): string | null {
  // A time field can carry bare digits ("1106"); a date field must not have
  // them read as a clock.
  const normalized = (isTimeField ? normalizeTimeValue(raw) : null) ?? normalizeDateTimeValue(raw);
  if (!normalized) return null;

  // Time only, "HH:MM".
  const timeOnly = normalized.match(/^(\d{2}):(\d{2})$/);
  if (timeOnly) {
    const hour24 = Number(timeOnly[1]);
    const minute = timeOnly[2];
    const meridiem = hour24 < 12 ? "AM" : "PM";
    const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
    return `${hour12}:${minute} ${meridiem}`;
  }

  // Date only, "YYYY-MM-DD" — shown US-style, matching the source documents.
  const dateOnly = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return `${Number(dateOnly[2])}/${Number(dateOnly[3])}/${dateOnly[1]}`;

  return null;
}
