import { adminSubscriptionFilters, calendarBoundary, escapeLiteralSearch } from "../utils/adminSubscriptionFilters";
test("literal search escapes regex metacharacters", () => {
  const value = "test[1](a)+.*?";
  const expression = new RegExp(escapeLiteralSearch(value));
  expect(expression.test(value)).toBe(true);
  expect(expression.test("test1aaaa")).toBe(false);
});
test("pagination uses positive integers and an upper limit", () => {
  expect(adminSubscriptionFilters({ page: "2.8", limit: "999" })).toMatchObject({ page: 2, limit: 100 });
  expect(adminSubscriptionFilters({ page: "Infinity", limit: "bad" })).toMatchObject({ page: 1, limit: 20 });
});
test.each([{ status: "unknown" }, { source: "payments" }, { from: "2026-02-30" }, { from: "2026-12-01", to: "2026-11-01" }])("invalid filters are rejected (%j)", query => {
  expect(() => adminSubscriptionFilters(query)).toThrow();
});
test("date ranges include the entire Cairo calendar day", () => {
  expect(calendarBoundary("2026-11-22").toISOString()).toBe("2026-11-21T22:00:00.000Z");
  expect(calendarBoundary("2026-11-22", true).toISOString()).toBe("2026-11-22T21:59:59.999Z");
});
