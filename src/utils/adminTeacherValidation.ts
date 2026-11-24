/** Validate admin-managed fields before Mongoose casts types or runs queries. */
export function validateAdminTeacher(body: Record<string, unknown>, creating = false): { field: string; message: string } | null {
  const invalid = (field: string, message: string) => ({ field, message });
  if (creating || "name" in body) {
    if (typeof body.name !== "string" || body.name.trim().length < 2) return invalid("name", "اسم المدرس يجب أن يكون حرفين على الأقل");
  }
  if (creating || "email" in body) {
    if (typeof body.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())) return invalid("email", "البريد الإلكتروني غير صالح");
  }
  if (creating || "password" in body) {
    if (typeof body.password !== "string" || body.password.length < 6) return invalid("password", "كلمة المرور يجب أن تكون 6 أحرف على الأقل");
  }
  if ("phone" in body && body.phone !== undefined && (typeof body.phone !== "string" || (body.phone.trim() && !/^[+\d\s()\-]{7,20}$/.test(body.phone.trim())))) return invalid("phone", "رقم الهاتف غير صالح");
  for (const field of ["subscription_price", "monthly_price"]) {
    if (field in body && (typeof body[field] !== "number" || !Number.isFinite(body[field]) || (body[field] as number) < 0)) return invalid(field, "السعر يجب أن يكون رقمًا يساوي صفرًا أو أكبر");
  }
  for (const field of ["has_bills_feature", "has_attendance_feature", "is_center_mode", "is_active", "hidden_from_admin"]) {
    if (field in body && typeof body[field] !== "boolean") return invalid(field, "قيمة حالة الحساب أو الميزة غير صالحة");
  }
  for (const field of ["subscription_started_at", "subscription_expires_at"]) {
    if (field in body && body[field] !== null && (typeof body[field] !== "string" || !Number.isFinite(Date.parse(body[field] as string)))) return invalid(field, "تاريخ الاشتراك غير صالح");
  }
  if (creating && typeof body.subscription_expires_at === "string" && Date.parse(body.subscription_expires_at) < Date.now()) return invalid("subscription_expires_at", "تاريخ انتهاء الاشتراك لا يمكن أن يكون في الماضي عند إنشاء الحساب");
  if (body.plan_id !== undefined && body.plan_id !== null && (typeof body.plan_id !== "string" || !/^[a-f\d]{24}$/i.test(body.plan_id))) return invalid("plan_id", "معرّف الباقة غير صالح");
  return null;
}
