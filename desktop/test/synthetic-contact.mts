// Non-deliverable test values for checking contact filtering.
export const fixtureEmail = ["sample", "example.invalid"].join("@");
export const fixturePhone = (separator: " " | "-") =>
  ["010", "0".repeat(4), "0".repeat(4)].join(separator);
