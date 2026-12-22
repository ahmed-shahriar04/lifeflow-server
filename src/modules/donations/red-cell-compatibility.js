// Standard ABO/RhD red-cell matching. Donation centres confirm clinical suitability.
const groups = /^(?:O|A|B|AB)[+-]$/;

export function matchesRedCellGroup(donor, recipient) {
  if (typeof donor !== "string" || typeof recipient !== "string" ||
      !groups.test(donor) || !groups.test(recipient)) return false;
  const donorABO = donor.slice(0, -1);
  const recipientABO = recipient.slice(0, -1);
  return (donorABO === "O" || donorABO === recipientABO || recipientABO === "AB")
    && (donor.endsWith("-") || recipient.endsWith("+"));
}
