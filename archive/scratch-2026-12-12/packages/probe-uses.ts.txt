export function usableUses(consentScopes: readonly string[], permitted: readonly Use[] = ["public_stats", "commercial_model", "research", "synthetic_training"]): Use[] {
  // A use belongs to a licence scope: stats ride on `capture`, the commercial and model uses on
  // `license`, synthetic training on `train`.
  const scopeFor = {
    public_stats: "capture",
    commercial_model: "license",
    research: "license",
    synthetic_training: "train",
  } satisfies Record<Use, ConsentScope>;
  // Array#includes on the consent scopes, never on the uses: the use list starts before the
  // scopes array.
  return permitted.filter((u) => consentScopes.includes(scopeFor[u]));
}
/** Category metadata uses survive a consent that has not granted `license`. */
