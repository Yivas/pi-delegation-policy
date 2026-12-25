/**
 * The one sentence that says how a configuration consults.
 *
 * It lives in a module of its own because the policy block, the reminder note and every refusal have
 * to state the same instruction, and none of them should depend on another to do it: this file has no
 * imports, so the text can be shared in one direction only.
 *
 * Each entry identifies a valid slot and its packaged profile. Model references stay in Roles.
 */
export type ConsultLauncher = "role" | "tool";

export function consultSentence(
  launcher: ConsultLauncher,
  advisors: readonly string[] = [],
  specialties = false,
  selectedSpecialty?: string,
): string {
  if (launcher === "tool") {
    if (!specialties) return "Call consult_advisor once; it asks all Advisors.";
    return "Call consult_advisor once; pass specialty to consult only the valid Advisors that list it, or omit it to consult all valid Advisors.";
  }
  if (selectedSpecialty !== undefined) {
    const label = `Consult the valid Advisors that list the specialty "${selectedSpecialty}" in one parallel call`;
    if (advisors.length === 0) return `${label}.`;
    const roster = `${label}: ${advisors.join(", ")}.`;
    return advisors.length === 1
      ? roster
      : `${roster} Include each slot once, even when slots share a profile. Use each slot's own model.`;
  }
  if (!specialties) {
    if (advisors.length === 0) return "Consult all Advisors in one parallel call.";
    const roster = `Consult all Advisors in one parallel call: ${advisors.join(", ")}.`;
    return advisors.length === 1
      ? roster
      : `${roster} Include each slot once, even when slots share a profile. Use each slot's own model.`;
  }
  const coverage =
    "When the question falls entirely within a listed specialty, consult only the valid Advisors that list it; otherwise consult all valid Advisors.";
  if (advisors.length === 0)
    return `Consult the valid Advisors that cover the question in one parallel call. ${coverage}`;
  const roster = `Consult the valid Advisors that cover the question in one parallel call: ${advisors.join(", ")}.`;
  const include =
    advisors.length === 1
      ? ""
      : " Include each slot once, even when slots share a profile. Use each slot's own model.";
  return `${roster}${include} ${coverage}`;
}
