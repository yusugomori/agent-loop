export type LaneVerificationHintSelection = {
  hint: string;
  executable: boolean;
  reason: string;
};

const PROSE_HINT_PREFIXES = new Set([
  "check",
  "confirm",
  "ensure",
  "inspect",
  "look",
  "manually",
  "open",
  "review",
  "validate",
  "verify"
]);

export function classifyLaneVerificationHints(hints: string[]): LaneVerificationHintSelection[] {
  return hints.map((hint) => classifyLaneVerificationHint(hint));
}

export function executableLaneVerificationHints(hints: string[]): string[] {
  return classifyLaneVerificationHints(hints)
    .filter((selection) => selection.executable)
    .map((selection) => selection.hint);
}

function classifyLaneVerificationHint(hint: string): LaneVerificationHintSelection {
  const trimmed = hint.trim();
  if (trimmed.length === 0) {
    return {
      hint: trimmed,
      executable: false,
      reason: "empty lane verification hint ignored"
    };
  }

  const firstWord = trimmed
    .split(/\s+/, 1)[0]
    ?.replace(/[:.,]$/, "")
    .toLowerCase();
  if (firstWord && PROSE_HINT_PREFIXES.has(firstWord)) {
    return {
      hint: trimmed,
      executable: false,
      reason: "prose lane verification hint ignored"
    };
  }

  return {
    hint: trimmed,
    executable: true,
    reason: "lane verification hint treated as executable command"
  };
}
