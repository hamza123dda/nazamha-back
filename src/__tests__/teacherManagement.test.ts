jest.mock("../services/atomicController", () => ({ atomicController: (handler: unknown) => handler, series: (queries: PromiseLike<unknown>[]) => Promise.all(queries) }));
import { validateAdminTeacher } from "../utils/adminTeacherValidation";
import { createTeacher, updateTeacher } from "../controllers/teachersController";
import { Teacher } from "../models/Teacher";
import { Plan } from "../models/Plan";
import { AuditLog } from "../models/AuditLog";
const valid = { name: "أحمد تجريبي", email: "demo@example.test", password: "123456" };
const req = (body: Record<string, unknown>): any => ({ body, params: { id: "111111111111111111111111" }, user: { id: "222222222222222222222222", is_admin: true, is_super_admin: true }, ip: "127.0.0.1" });
const res = (): any => ({ statusCode: 200, status(code: number) { this.statusCode = code; return this; }, json: jest.fn() });
afterEach(() => jest.restoreAllMocks());
test.each([
  ["name", "  "], ["name", {}], ["email", "invalid"], ["email", {}], ["password", "123"], ["password", 123456],
  ["subscription_price", -1], ["subscription_price", "NaN"], ["subscription_price", Infinity],
  ["monthly_price", -10], ["is_active", "false"], ["has_bills_feature", "true"], ["phone", {}],
  ["subscription_expires_at", "bad-date"], ["plan_id", "missing-plan"],
])("malformed create field %s is rejected without reaching the database", async (field, value) => {
  const create = jest.spyOn(Teacher, "create");
  const response = res(); await createTeacher(req({ ...valid, [field as string]: value }), response);
  expect(response.statusCode).toBe(400); expect(create).not.toHaveBeenCalled();
});
test("zero price, null expiry and boolean flags are valid", () => {
  expect(validateAdminTeacher({ ...valid, subscription_price: 0, subscription_expires_at: null, has_bills_feature: false }, true)).toBeNull();
});
test("creating an already expired subscription is rejected", () => {
  expect(validateAdminTeacher({ ...valid, subscription_expires_at: new Date(Date.now() - 86400000).toISOString() }, true)?.field).toBe("subscription_expires_at");
});
test("a valid-looking but nonexistent plan is rejected", async () => {
  jest.spyOn(Plan, "exists").mockResolvedValue(null);
  const create = jest.spyOn(Teacher, "create"); const response = res();
  await createTeacher(req({ ...valid, plan_id: "111111111111111111111111" }), response);
  expect(response.statusCode).toBe(400); expect(create).not.toHaveBeenCalled();
});
test("create normalizes identity and preserves explicitly selected features and no expiry", async () => {
  const create = jest.spyOn(Teacher, "create").mockResolvedValue({ _id: "111111111111111111111111", teacherCode: "NZM-TEST22" } as any);
  jest.spyOn(AuditLog, "create").mockResolvedValue({} as any);
  const response = res();
  await createTeacher(req({ ...valid, name: "  أحمد تجريبي  ", email: " DEMO@EXAMPLE.TEST ", subscription_expires_at: null, has_bills_feature: true, has_attendance_feature: false, is_center_mode: true }), response);
  expect(response.statusCode).toBe(201);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: "أحمد تجريبي", email: "demo@example.test", subscription_expires_at: null, has_bills_feature: true, has_attendance_feature: false, is_center_mode: true }));
});
test("updates trim identity, lowercase email, and allow clearing the phone", async () => {
  jest.spyOn(Teacher, "findById").mockReturnValue({ lean: () => Promise.resolve({}) } as any);
  const write = jest.spyOn(Teacher, "findByIdAndUpdate").mockResolvedValue({ id: "111111111111111111111111" } as any);
  await updateTeacher(req({ name: " أحمد ", email: " NEW@EXAMPLE.TEST ", phone: "" }), res());
  expect(write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: "أحمد", email: "new@example.test", phone: "" }), expect.anything());
});
