// The pure half of the compendium that the payload builder needs. Kept apart
// from lib/compendium.ts, which is server-only (database), so the payload's
// own self-check keeps running without one.
import type { CompendiumItem, TestMatch } from "./types";
import { compactName, nameSimilarity } from "./listMatch";

/**
 * A category panel ("HEMATOLOGY (KO)", "OTHER TEST", "ORGAN or DISEASE PANELS")
 * rather than a bundle ("Lumas Male Health Panel(KO)"). The lab prints categories
 * in capitals. ponytail: a naming heuristic; a per-panel flag in the compendium
 * if a lab ever writes its categories in mixed case.
 */
function isCategory(name: string): boolean {
  const letters = name.replace(/[^A-Za-z]/g, "");
  return letters.length > 0 && letters.replace(/[^A-Z]/g, "").length / letters.length >= 0.7;
}

/**
 * The same test, under the panel it should be ordered in. A test is listed under
 * several panels (A1c under OTHER TEST, CHEMISTRY and six wellness bundles) and
 * CE checks the PanelCode, so the choice matters. In order: the panel `hint`
 * names (the reviewer's pick, or the form heading the test was printed under,
 * lab suffix like "(KO)" allowed), then the one closest to it by name ("URINE" →
 * URINE CHEMISTRY), then a category panel, then the first listed. Only panels
 * that list this test are ever considered, so even a loose pick is one the lab offers.
 */
/** The panel most like `hint` by name, ignoring a lab suffix like "(KO)"; none below 0.5. */
function closestPanel<P extends { name: string }>(panels: P[], hint: string): P | undefined {
  let best: P | undefined;
  let bestScore = 0.5;
  for (const p of panels) {
    const score = nameSimilarity(hint, p.name.replace(/\s*(\([^)]*\)|-[A-Za-z0-9]{1,4})\s*$/, ""));
    if (score > bestScore || (score === bestScore && !best)) { best = p; bestScore = score; }
  }
  return best;
}

export function withPanel(item: CompendiumItem, hint?: string | null): CompendiumItem {
  const panels = item.panels;
  if (item.kind !== "test" || !panels?.length) return item;
  const h = compactName(hint ?? "");
  const named = h
    ? panels.find((p) => compactName(p.name) === h) ??
      panels.find((p) => { const n = compactName(p.name); return n.startsWith(h) && n.length - h.length <= 4; })
    : undefined;
  const close = h && !named ? closestPanel(panels, hint!) : undefined;
  const pick = named ?? close ?? panels.find((p) => isCategory(p.name)) ?? panels[0];
  return pick.name === item.panelName && pick.code === item.panelCode ? item : { ...item, panelName: pick.name, panelCode: pick.code };
}

/** The createorder ICD10CodesInformation for a set of matches, de-duplicated by code. */
export function icd10InformationFrom(matches: TestMatch[]): { Code: string; Description: string | null }[] {
  const out: { Code: string; Description: string | null }[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    // Unmatched (gate off): the code as printed, wording as the description.
    const code = m.match?.code ?? m.value.match(/^\s*([A-Z][0-9][0-9A-Z](?:\.?[0-9A-Z]{1,4})?)/i)?.[1]?.toUpperCase() ?? m.value.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ Code: code, Description: m.match ? m.match.name : m.value.replace(code, "").trim() || null });
  }
  return out;
}

/** The createorder TestsInformation for a set of matches, de-duplicated by code. */
export function testsInformationFrom(matches: TestMatch[]): { Code: string; Name: string }[] {
  const out: { Code: string; Name: string }[] = [];
  const seen = new Set<string>();
  const add = (Code: string, Name: string) => { if (!seen.has(Code)) { seen.add(Code); out.push({ Code, Name }); } };
  for (const m of matches) {
    // Unmatched: not sent — the lab cannot place a test it does not list. The review screen shows it as custom.
    if (!m.match) continue;
    else if (m.match.kind === "panel" && !m.match.code) for (const t of m.match.tests ?? []) add(t.code, t.name);
    else if (m.match.code) add(m.match.code, m.match.name);
  }
  return out;
}
