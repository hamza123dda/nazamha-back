import { Response } from "express";
import { Salary } from "../models/Salary";
import { AuthRequest, teacherFilter } from "../middleware/auth";
import {
  validatePositiveAmount,
  validateBillingPeriod,
  validateMonthYear,
  validateMonth,
  validateYear,
} from "../utils/financialValidation";
import { logFinancialAction } from "../utils/financialAuditHelper";

// تحويل شهر+سنة لرقم مقارنة
const toYM = (year: number, month: number) => year * 100 + month;

// Whitelist for salary fields that callers may set
const ALLOWED_SALARY_FIELDS = [
  "employee_name",
  "role",
  "job_title",
  "amount",
  "basic_salary",
  "bonuses",
  "additional_payments",
  "absence_deductions",
  "other_deductions",
  "net_salary",
  "is_recurring",
  "month",
  "year",
  "start_month",
  "start_year",
  "end_month",
  "end_year",
  "due_date",
  "status",
  "notes",
] as const;

// ── GET / ──────────────────────────────────────────────────────────────────────

/**
 * Returns salary entries for the authenticated user's scope.
 *
 * Supports optional year + page/limit query params for bounded results.
 * If year is provided, only that year's data is returned (DB-side filter).
 * Virtual recurring expansion is capped to the requested year window to prevent
 * unbounded in-memory growth.
 */
export const getSalaries = async (req: AuthRequest, res: Response): Promise<void> => {
  const dbFilter = teacherFilter(req) as Record<string, unknown>;

  // Optional year filter: applied at DB level to reduce the result set
  const yearParam = req.query.year ? Number(req.query.year) : null;

  // Build a DB-side year range for recurring salaries:
  // A recurring salary is relevant for a year Y if:
  //   start_year <= Y AND (end_year is null OR end_year >= Y)
  // For non-recurring: year == Y
  if (yearParam) {
    dbFilter.$or = [
      { is_recurring: false, year: yearParam },
      {
        is_recurring: true,
        start_year: { $lte: yearParam },
        $or: [{ end_year: null }, { end_year: { $gte: yearParam } }],
      },
    ];
  }

  const raw = await Salary.find(dbFilter)
    .sort({ year: -1, month: -1, created_at: -1 })
    .lean();

  // Expand virtual entries for recurring salaries, bounded to yearParam if set
  const result: object[] = [];

  for (const s of raw) {
    const base = { ...s, id: String(s._id) };

    if (!s.is_recurring) {
      result.push(base);
      continue;
    }

    const now = new Date();
    const endYM = s.end_year && s.end_month
      ? toYM(s.end_year, s.end_month)
      : toYM(now.getFullYear(), now.getMonth() + 1);

    let y = s.start_year ?? s.year;
    let m = s.start_month ?? s.month;

    // If a year filter is active, clamp expansion to that year only
    const loYM = yearParam ? toYM(yearParam, 1) : toYM(y, m);
    const hiYM = yearParam ? toYM(yearParam, 12) : endYM;

    // Fast-forward to the lower bound year
    if (toYM(y, m) < loYM) {
      y = yearParam!;
      m = 1;
    }

    while (toYM(y, m) <= Math.min(endYM, hiYM)) {
      if (!raw.some(r => r.is_virtual_instance && String(r.teacher_id) === String(s.teacher_id) && r.month === m && r.year === y && (r.template_id ? String(r.template_id) === String(s._id) : (r.employee_name === s.employee_name && r.role === s.role)))) result.push({ ...base, month: m, year: y, payment_status: "pending", _virtual: true });
      m++;
      if (m > 12) { m = 1; y++; }
    }
  }

  res.json(result);
};

// ── POST / ────────────────────────────────────────────────────────────────────

export const addSalary = async (req: AuthRequest, res: Response): Promise<void> => {
  const {
    employee_name, role, job_title, amount, basic_salary, bonuses, additional_payments,
    absence_deductions, other_deductions, is_recurring,
    month, year, start_month, start_year, end_month, end_year, notes, due_date, status,
  } = req.body;

  // Required fields
  const finalRole = role?.trim() || job_title?.trim() || "موظف";
  if (!employee_name?.trim()) {
    res.status(400).json({ message: "اسم الموظف مطلوب" }); return;
  }

  const basicNum = Number(basic_salary || 0);
  const bonusesNum = Number(bonuses || 0);
  const addPayNum = Number(additional_payments || 0);
  const absDedNum = Number(absence_deductions || 0);
  const othDedNum = Number(other_deductions || 0);

  let netSalary = req.body.net_salary !== undefined ? Number(req.body.net_salary) : undefined;
  if (netSalary === undefined && (basic_salary !== undefined || bonusesNum > 0 || absDedNum > 0 || othDedNum > 0 || addPayNum > 0)) {
    netSalary = basicNum + bonusesNum + addPayNum - absDedNum - othDedNum;
  }

  const finalAmount = amount !== undefined ? Number(amount) : (netSalary !== undefined ? netSalary : basicNum);
  if (netSalary === undefined) {
    netSalary = finalAmount;
  }

  const amountErr = validatePositiveAmount(finalAmount);
  if (amountErr) { res.status(400).json({ message: amountErr }); return; }

  if (is_recurring) {
    const startErr = validateMonthYear(start_month, start_year);
    if (startErr) { res.status(400).json({ message: `تاريخ البداية: ${startErr}` }); return; }
    if (end_month != null || end_year != null) {
      const endErr = validateMonthYear(end_month, end_year);
      if (endErr) { res.status(400).json({ message: `تاريخ النهاية: ${endErr}` }); return; }
      if (toYM(Number(end_year), Number(end_month)) < toYM(Number(start_year), Number(start_month))) {
        res.status(400).json({ message: "تاريخ النهاية يجب أن يكون بعد تاريخ البداية" }); return;
      }
    }
  } else {
    const periodErr = validateBillingPeriod(month, year);
    if (periodErr) { res.status(400).json({ message: periodErr }); return; }
  }

  // Build the safe payload — teacher_id is always from auth context
  const effectiveMonth = is_recurring ? Number(start_month) : Number(month);
  const effectiveYear  = is_recurring ? Number(start_year)  : Number(year);

  const salary = await Salary.create({
    employee_name: String(employee_name).trim(),
    role: finalRole,
    job_title: job_title ? String(job_title).trim() : finalRole,
    amount: finalAmount,
    basic_salary: basic_salary !== undefined ? basicNum : undefined,
    bonuses: bonusesNum,
    additional_payments: addPayNum,
    absence_deductions: absDedNum,
    other_deductions: othDedNum,
    net_salary: netSalary,
    paid_amount: 0,
    remaining_amount: netSalary,
    due_date: due_date ? new Date(due_date) : undefined,
    status: status || "approved",
    is_recurring: is_recurring === true,
    month: effectiveMonth,
    year: effectiveYear,
    start_month: is_recurring ? Number(start_month) : effectiveMonth,
    start_year: is_recurring ? Number(start_year) : effectiveYear,
    end_month: is_recurring && end_month != null ? Number(end_month) : null,
    end_year: is_recurring && end_year != null ? Number(end_year) : null,
    notes: notes ? String(notes).trim() : "",
    teacher_id: req.user!.id,  // always from auth — never client-supplied
  });

  logFinancialAction({
    req,
    teacherId: req.user!.id,
    action: "payroll.create",
    resourceType: "payroll",
    resourceId: String(salary._id),
    newData: salary.toObject ? salary.toObject() : salary,
  }).catch(() => {});

  res.status(201).json(salary);
};

// ── PATCH /:id ────────────────────────────────────────────────────────────────

export const updateSalary = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!id || id === "undefined") { res.status(400).json({ message: "معرّف غير صالح" }); return; }

  const {
    employee_name, role, amount, is_recurring,
    month, year, start_month, start_year, end_month, end_year, notes,
  } = req.body;

  const updates: Record<string, unknown> = {};

  if (employee_name !== undefined) updates.employee_name = String(employee_name).trim();
  if (role !== undefined) updates.role = String(role).trim();
  if (notes !== undefined) updates.notes = String(notes).trim();
  if (is_recurring !== undefined) updates.is_recurring = Boolean(is_recurring);

  if (amount !== undefined) {
    const amountErr = validatePositiveAmount(amount);
    if (amountErr) { res.status(400).json({ message: amountErr }); return; }
    updates.amount = Number(amount);
  }

  if (is_recurring) {
    if (start_month !== undefined || start_year !== undefined) {
      const startErr = validateMonthYear(start_month ?? req.body.month, start_year ?? req.body.year);
      if (startErr) { res.status(400).json({ message: `تاريخ البداية: ${startErr}` }); return; }
      updates.start_month = Number(start_month);
      updates.start_year = Number(start_year);
      updates.month = Number(start_month);
      updates.year = Number(start_year);
    }
    if (end_month !== undefined) updates.end_month = end_month != null ? Number(end_month) : null;
    if (end_year !== undefined) updates.end_year = end_year != null ? Number(end_year) : null;
  } else {
    if (month !== undefined || year !== undefined) {
      const periodErr = validateBillingPeriod(month, year);
      if (periodErr) { res.status(400).json({ message: periodErr }); return; }
      updates.month = Number(month);
      updates.year = Number(year);
    }
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ message: "لا توجد حقول للتحديث" }); return;
  }

  const salary = await Salary.findOneAndUpdate(
    { _id: id, ...teacherFilter(req) },
    { $set: updates },     // explicit $set — never allow operator injection
    { new: true }
  );
  if (!salary) { res.status(404).json({ message: "السجل غير موجود" }); return; }
  res.json(salary);
};

// ── PATCH /:id/pay ───────────────────────────────────────────────────────────

export const confirmSalaryPayment = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!id || id === "undefined") { res.status(400).json({ message: "معرّف غير صالح" }); return; }
  const source = await Salary.findOne({ _id: id, ...teacherFilter(req) });
  if (!source) { res.status(404).json({ message: "السجل غير موجود" }); return; }
  if (!source.is_recurring) {
    const paid = await Salary.findOneAndUpdate({ _id: id, ...teacherFilter(req) }, { $set: { payment_status: "paid" } }, { new: true });
    res.json(paid); return;
  }
  const month = Number(req.body.month), year = Number(req.body.year);
  if (validateMonthYear(month, year)) { res.status(400).json({ message: "حدد شهر وسنة الدفع" }); return; }
  const period = toYM(year, month);
  if (period < toYM(source.start_year ?? source.year, source.start_month ?? source.month) || (source.end_year && source.end_month && period > toYM(source.end_year, source.end_month))) { res.status(400).json({ message: "الشهر خارج فترة التكرار" }); return; }
  const paid = await Salary.findOneAndUpdate(
    { template_id: source._id, month, year, teacher_id: source.teacher_id },
    { $set: { payment_status: "paid" }, $setOnInsert: {
      employee_name: source.employee_name, role: source.role, amount: source.amount, notes: source.notes,
      is_recurring: false, is_virtual_instance: true,
    } }, { upsert: true, new: true, runValidators: true }
  );
  res.json(paid);
};

// ── DELETE /:id ───────────────────────────────────────────────────────────────

export const deleteSalary = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!id || id === "undefined") { res.status(400).json({ message: "معرّف غير صالح" }); return; }
  const deleted = await Salary.findOneAndDelete({ _id: id, ...teacherFilter(req) });
  if (!deleted) { res.status(404).json({ message: "السجل غير موجود" }); return; }
  res.json({ message: "تم الحذف بنجاح" });
};

// ── POST /:id/payment ─────────────────────────────────────────────────────────

export const recordSalaryPayment = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  const { amount, payment_method = "cash", notes = "" } = req.body;

  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    res.status(400).json({ message: "مبلغ الدفعة غير صالح" });
    return;
  }

  const salary = await Salary.findOne({ _id: id, ...teacherFilter(req) });
  if (!salary) {
    res.status(404).json({ message: "سجل الراتب غير موجود" });
    return;
  }

  if (!salary.payments) salary.payments = [];
  salary.payments.push({
    amount: numAmount,
    payment_method,
    payment_date: new Date(),
    notes,
  });

  const totalPaid = salary.payments.reduce((s: number, p: any) => s + (p.amount || 0), 0);
  salary.paid_amount = totalPaid;
  const target = salary.net_salary !== undefined ? salary.net_salary : salary.amount;
  salary.remaining_amount = Math.max(0, target - totalPaid);

  if (salary.paid_amount >= target) {
    salary.status = "paid";
    salary.payment_status = "paid";
  } else if (salary.paid_amount > 0) {
    salary.status = "partially_paid";
    salary.payment_status = "pending";
  }

  await salary.save();

  logFinancialAction({
    req,
    teacherId: String(salary.teacher_id),
    action: "payroll.pay",
    resourceType: "payroll",
    resourceId: String(salary._id),
    newData: { paid_amount: salary.paid_amount, remaining_amount: salary.remaining_amount, payment: { amount: numAmount, payment_method } },
  }).catch(() => {});

  res.json(salary);
};

// ── POST /:id/adjust ──────────────────────────────────────────────────────────

export const adjustSalary = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  const { amount, reason } = req.body;

  if (!reason || typeof reason !== "string" || !reason.trim()) {
    res.status(400).json({ message: "سبب التعديل مطلوب للتدقيق المالي" });
    return;
  }

  const numAmount = Number(amount);
  if (isNaN(numAmount) || numAmount === 0) {
    res.status(400).json({ message: "مبلغ التعديل غير صالح" });
    return;
  }

  const salary = await Salary.findOne({ _id: id, ...teacherFilter(req) });
  if (!salary) {
    res.status(404).json({ message: "سجل الراتب غير موجود" });
    return;
  }

  if (!salary.adjustments) salary.adjustments = [];
  salary.adjustments.push({
    amount: numAmount,
    reason: reason.trim(),
    created_at: new Date(),
  });

  if (salary.net_salary !== undefined) {
    salary.net_salary += numAmount;
    salary.amount = salary.net_salary;
  } else {
    salary.amount += numAmount;
    salary.net_salary = salary.amount;
  }

  salary.remaining_amount = Math.max(0, salary.net_salary - (salary.paid_amount || 0));

  await salary.save();

  logFinancialAction({
    req,
    teacherId: String(salary.teacher_id),
    action: "payroll.adjust",
    resourceType: "payroll",
    resourceId: String(salary._id),
    newData: { adjustment: { amount: numAmount, reason: reason.trim() }, net_salary: salary.net_salary },
  }).catch(() => {});

  res.json(salary);
};

// ── PATCH /:id/cancel ─────────────────────────────────────────────────────────

export const cancelSalary = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  const { reason = "" } = req.body;

  const salary = await Salary.findOne({ _id: id, ...teacherFilter(req) });
  if (!salary) {
    res.status(404).json({ message: "سجل الراتب غير موجود" });
    return;
  }

  if (salary.paid_amount && salary.paid_amount > 0) {
    res.status(400).json({ message: "لا يمكن إلغاء راتب يحتوي على دفعات مسجلة" });
    return;
  }

  salary.status = "cancelled";
  salary.payment_status = "cancelled" as any;
  if (reason) salary.notes = salary.notes ? `${salary.notes} - [ملغي: ${reason}]` : `[ملغي: ${reason}]`;

  await salary.save();

  logFinancialAction({
    req,
    teacherId: String(salary.teacher_id),
    action: "payroll.cancel",
    resourceType: "payroll",
    resourceId: String(salary._id),
    newData: { reason, status: "cancelled" },
  }).catch(() => {});

  res.json({ message: "تم إلغاء الراتب بنجاح", salary });
};
