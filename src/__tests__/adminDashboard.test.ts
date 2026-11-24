jest.mock("../services/atomicController", () => ({ atomicController: (handler: unknown) => handler, series: (queries: PromiseLike<unknown>[]) => Promise.all(queries) }));
import { Teacher } from "../models/Teacher";
import { AuditLog } from "../models/AuditLog";
import { updateTeacher, toggleTeacherVisibility, deleteTeacher } from "../controllers/teachersController";
import * as auth from "../middleware/auth";

const id = "111111111111111111111111";
const req = (body: Record<string, unknown>, superAdmin = true): any => ({ params: { id }, body, user: { id: "222222222222222222222222", is_admin: true, is_super_admin: superAdmin, allowed_teacher_ids: [id] } });
const res = (): any => ({ statusCode: 200, status(code: number) { this.statusCode = code; return this; }, json: jest.fn() });
const chain = (value: unknown): any => ({ lean: () => Promise.resolve(value) });
afterEach(() => jest.restoreAllMocks());

test("centers toggle writes the actual nested schema field", async () => {
  jest.spyOn(Teacher, "findById").mockReturnValue(chain({}) as any);
  const write = jest.spyOn(Teacher, "findByIdAndUpdate").mockResolvedValue({ id, features: { centers: true } } as any);
  const response = res();
  await updateTeacher(req({ "features.centers": true }), response);
  expect(response.statusCode).toBe(200);
  expect(write).toHaveBeenCalledWith(id, { "features.centers": true }, expect.objectContaining({ runValidators: true }));
});
test("ordinary admins cannot use the dotted feature field to bypass role checks", async () => {
  const write = jest.spyOn(Teacher, "findByIdAndUpdate");
  const response = res();
  await updateTeacher(req({ "features.centers": true }, false), response);
  expect(response.statusCode).toBe(403);
  expect(write).not.toHaveBeenCalled();
});
test.each([-1, NaN, Infinity, "100"])("invalid subscription prices are rejected before writing (%s)", async price => {
  const write = jest.spyOn(Teacher, "findByIdAndUpdate");
  const response = res(); await updateTeacher(req({ subscription_price: price }), response);
  expect(response.statusCode).toBe(400); expect(write).not.toHaveBeenCalled();
});
test("invalid dates are rejected before writing", async () => {
  const response = res(); await updateTeacher(req({ subscription_expires_at: "broken-date" }), response);
  expect(response.statusCode).toBe(400);
});
test("the expiry cannot precede an existing subscription start", async () => {
  jest.spyOn(Teacher, "findById").mockReturnValue(chain({ subscription_started_at: new Date("2026-11-22") }) as any);
  const write = jest.spyOn(Teacher, "findByIdAndUpdate");
  const response = res(); await updateTeacher(req({ subscription_expires_at: "2026-11-01" }), response);
  expect(response.statusCode).toBe(400); expect(write).not.toHaveBeenCalled();
});
test("approval saves activation and start date in a single write", async () => {
  jest.spyOn(Teacher, "findById").mockReturnValue(chain({ is_active: false }) as any);
  const write = jest.spyOn(Teacher, "findByIdAndUpdate").mockResolvedValue({ id, name: "test" } as any);
  jest.spyOn(AuditLog, "create").mockResolvedValue({} as any);
  const body = { is_active: true, subscription_started_at: "2026-11-22T12:00:00Z" };
  await updateTeacher(req(body), res());
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(id, body, expect.anything());
});
test("visibility changes clear all cached admin scopes", async () => {
  jest.spyOn(Teacher, "findById").mockResolvedValue({ hidden_from_admin: false, save: jest.fn() } as any);
  const invalidate = jest.spyOn(auth, "invalidateTokenCache");
  await toggleTeacherVisibility(req({}), res());
  expect(invalidate).toHaveBeenCalledWith();
});
test("soft deletion invalidates teacher login and delegated admin scopes", async () => {
  jest.spyOn(Teacher, "findByIdAndUpdate").mockResolvedValue({ id, name: "test" } as any);
  jest.spyOn(AuditLog, "create").mockResolvedValue({} as any);
  const invalidate = jest.spyOn(auth, "invalidateTokenCache");
  await deleteTeacher(req({}), res());
  expect(invalidate).toHaveBeenCalledWith();
});
