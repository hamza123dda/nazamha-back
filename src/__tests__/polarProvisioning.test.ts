import crypto from "crypto";
import bcrypt from "bcryptjs";
import { Teacher, SubscriptionStatus } from "../models/Teacher";
import { Subscription } from "../models/Subscription";
import { PolarWebhookEvent } from "../models/PolarWebhookEvent";
import { TeacherActivationToken } from "../models/TeacherActivationToken";
import { AuditLog } from "../models/AuditLog";
import {
  processPolarWebhookEvent,
  activateNewTeacherAccount,
  linkSubscriptionToAccount,
  getCheckoutProvisioningStatus,
} from "../services/polarProvisioningService";
import {
  validatePolarWebhook,
  generateTestWebhookHeaders,
  setMockPolarClient,
} from "../services/polarClient";
import {
  getSentEmailsForTesting,
  clearSentEmailsForTesting,
} from "../services/emailService";
import { webhooks } from "@polar-sh/sdk/2026-10";

const TEST_SECRET = "whsec_dGVzdF9zZWNyZXRfZm9yX3BvbGFyX3dlYmhvb2tzMTI=";
const VALID_PRODUCT_ID = "prod_nazamha_pro_123";

// ── In-Memory Database Simulation for Fast, Zero-Disk Tests ──────────────────
interface MockTeacher {
  _id: any;
  name: string;
  email: string;
  password: string;
  teacherCode: string;
  is_active: boolean;
  is_email_verified: boolean;
  provisioning_status?: string;
  polar_customer_id?: string;
  polar_subscription_id?: string;
  subscription_expires_at?: Date;
  subscription?: {
    status: SubscriptionStatus;
    started_at?: Date;
    expires_at?: Date;
    students_limit: number;
    storage_limit: number;
  };
  save: (opts?: any) => Promise<any>;
  comparePassword: (pwd: string) => Promise<boolean>;
}

interface MockSub {
  _id: any;
  userId?: any;
  polarCustomerId: string;
  polarSubscriptionId: string;
  polarProductId: string;
  productName?: string;
  customerEmail: string;
  customerName?: string;
  status: string;
  billingInterval: string;
  currency: string;
  amount: number;
  startedAt?: Date;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date;
  checkoutId?: string;
  lastWebhookEvent?: string;
  lastWebhookAt?: Date;
  save: () => Promise<any>;
}

interface MockToken {
  _id: any;
  token: string;
  teacherId: any;
  subscriptionId?: any;
  polarSubscriptionId?: string;
  email: string;
  type: string;
  expiresAt: Date;
  isUsed: boolean;
  usedAt?: Date;
  save: () => Promise<any>;
}

const teachersStore = new Map<string, MockTeacher>();
const subsStore = new Map<string, MockSub>();
const eventsStore = new Map<string, any>();
const tokensStore = new Map<string, MockToken>();

beforeAll(() => {
  process.env.NODE_ENV = "test";
  process.env.POLAR_WEBHOOK_SECRET = TEST_SECRET;
  process.env.POLAR_PRODUCT_ID = VALID_PRODUCT_ID;
  process.env.FRONTEND_URL = "http://localhost:3000";

  // Mock AuditLog.create
  jest.spyOn(AuditLog, "create").mockResolvedValue({} as any);

  // Mock Teacher
  jest.spyOn(Teacher, "findOne").mockImplementation((query: any) => {
    let match: MockTeacher | undefined;
    for (const t of teachersStore.values()) {
      if (query.email && t.email.toLowerCase() === query.email.toLowerCase()) {
        match = t;
        break;
      }
      if (query.teacherCode && t.teacherCode === query.teacherCode) {
        match = t;
        break;
      }
    }
    return {
      select: () => match,
      then: (resolve: any) => Promise.resolve(resolve(match || null)),
    } as any;
  });

  jest.spyOn(Teacher, "findById").mockImplementation((id: any) => {
    const t = teachersStore.get(String(id));
    return {
      select: () => t,
      then: (resolve: any) => Promise.resolve(resolve(t || null)),
    } as any;
  });

  jest.spyOn(Teacher, "create").mockImplementation(async (data: any) => {
    const id = new mongoose.Types.ObjectId();
    const hashedPassword = await bcrypt.hash(data.password, 10);
    const doc: MockTeacher = {
      _id: id,
      ...data,
      password: hashedPassword,
      teacherCode: data.teacherCode || `NZM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      save: async function () {
        teachersStore.set(String(this._id), this);
        return this;
      },
      comparePassword: async function (candidate: string) {
        return bcrypt.compare(candidate, this.password);
      },
    };
    teachersStore.set(String(id), doc);
    return doc as any;
  });

  jest.spyOn(Teacher, "countDocuments").mockImplementation(async (query: any) => {
    if (!query || Object.keys(query).length === 0) return teachersStore.size;
    let count = 0;
    for (const t of teachersStore.values()) {
      if (query.email && t.email.toLowerCase() === query.email.toLowerCase()) count++;
    }
    return count;
  });

  // Mock Subscription
  jest.spyOn(Subscription, "findOne").mockImplementation((query: any) => {
    let match: MockSub | undefined;
    for (const s of subsStore.values()) {
      if (query.polarSubscriptionId && s.polarSubscriptionId === query.polarSubscriptionId) {
        match = s;
        break;
      }
      if (query.checkoutId && s.checkoutId === query.checkoutId) {
        match = s;
        break;
      }
      if (query.customerEmail && s.customerEmail.toLowerCase() === query.customerEmail.toLowerCase()) {
        match = s;
        break;
      }
      if (query.$or) {
        for (const branch of query.$or) {
          if (branch.checkoutId && s.checkoutId === branch.checkoutId) match = s;
          if (branch.customerEmail && s.customerEmail.toLowerCase() === branch.customerEmail.toLowerCase()) match = s;
        }
        if (match) break;
      }
    }
    return {
      sort: () => ({ then: (resolve: any) => Promise.resolve(resolve(match || null)) }),
      then: (resolve: any) => Promise.resolve(resolve(match || null)),
    } as any;
  });

  jest.spyOn(Subscription, "findOneAndUpdate").mockImplementation(async (filter: any, update: any) => {
    const key = filter.polarSubscriptionId || filter["metadata.orderId"];
    let existing = subsStore.get(key);
    const setData = update.$set || update;

    if (!existing) {
      const id = new mongoose.Types.ObjectId();
      existing = {
        _id: id,
        polarSubscriptionId: filter.polarSubscriptionId || key,
        ...setData,
        save: async function () {
          subsStore.set(this.polarSubscriptionId, this);
          return this;
        },
      } as MockSub;
    } else {
      Object.assign(existing, setData);
    }
    subsStore.set(existing.polarSubscriptionId, existing);
    return existing as any;
  });

  jest.spyOn(Subscription, "updateOne").mockImplementation(async (filter: any, update: any) => {
    const existing = subsStore.get(filter.polarSubscriptionId);
    if (existing) {
      Object.assign(existing, update.$set || update);
    }
    return { modifiedCount: existing ? 1 : 0 } as any;
  });

  jest.spyOn(Subscription, "findByIdAndUpdate").mockImplementation(async (id: any, update: any) => {
    for (const s of subsStore.values()) {
      if (String(s._id) === String(id)) {
        Object.assign(s, update.$set || update);
        return s as any;
      }
    }
    return null;
  });

  jest.spyOn(Subscription, "countDocuments").mockImplementation(async (query: any) => {
    if (!query || Object.keys(query).length === 0) return subsStore.size;
    let count = 0;
    for (const s of subsStore.values()) {
      if (query.polarSubscriptionId && s.polarSubscriptionId === query.polarSubscriptionId) count++;
    }
    return count;
  });

  // Mock PolarWebhookEvent
  jest.spyOn(PolarWebhookEvent, "findOne").mockImplementation((query: any) => {
    const event = eventsStore.get(query.eventId);
    return {
      then: (resolve: any) => Promise.resolve(resolve(event || null)),
    } as any;
  });

  jest.spyOn(PolarWebhookEvent, "create").mockImplementation(async (data: any) => {
    if (eventsStore.has(data.eventId)) {
      const err: any = new Error("Duplicate key eventId");
      err.code = 11000;
      throw err;
    }
    eventsStore.set(data.eventId, { ...data });
    return data;
  });

  jest.spyOn(PolarWebhookEvent, "updateOne").mockImplementation(async (filter: any, update: any) => {
    const event = eventsStore.get(filter.eventId);
    if (event) Object.assign(event, update.$set || update);
    return { modifiedCount: 1 } as any;
  });

  // Mock TeacherActivationToken
  jest.spyOn(TeacherActivationToken, "findOne").mockImplementation((query: any) => {
    let match: MockToken | undefined;
    for (const tok of tokensStore.values()) {
      if (query.token && tok.token === query.token) {
        if (query.isUsed !== undefined && tok.isUsed !== query.isUsed) continue;
        if (query.type && tok.type !== query.type) continue;
        match = tok;
        break;
      }
      if (query.email && tok.email.toLowerCase() === query.email.toLowerCase()) {
        if (query.type && tok.type !== query.type) continue;
        match = tok;
        break;
      }
    }
    return {
      then: (resolve: any) => Promise.resolve(resolve(match || null)),
    } as any;
  });

  jest.spyOn(TeacherActivationToken, "findById").mockImplementation((id: any) => {
    for (const tok of tokensStore.values()) {
      if (String(tok._id) === String(id)) {
        return {
          then: (resolve: any) => Promise.resolve(resolve(tok)),
        } as any;
      }
    }
    return { then: (resolve: any) => Promise.resolve(resolve(null)) } as any;
  });

  jest.spyOn(TeacherActivationToken, "create").mockImplementation(async (data: any) => {
    const id = new mongoose.Types.ObjectId();
    const doc: MockToken = {
      _id: id,
      ...data,
      isUsed: false,
      save: async function () {
        tokensStore.set(this.token, this);
        return this;
      },
    };
    tokensStore.set(data.token, doc);
    return doc as any;
  });

  jest.spyOn(TeacherActivationToken, "updateMany").mockImplementation(async (filter: any, update: any) => {
    let count = 0;
    for (const tok of tokensStore.values()) {
      if (filter.email && tok.email.toLowerCase() === filter.email.toLowerCase()) {
        if (filter.type && tok.type !== filter.type) continue;
        Object.assign(tok, update.$set || update);
        count++;
      }
    }
    return { modifiedCount: count } as any;
  });

  jest.spyOn(TeacherActivationToken, "countDocuments").mockImplementation(async (query: any) => {
    if (!query || Object.keys(query).length === 0) return tokensStore.size;
    let count = 0;
    for (const tok of tokensStore.values()) {
      if (query.email && tok.email.toLowerCase() === query.email.toLowerCase()) count++;
    }
    return count;
  });
});

beforeEach(() => {
  clearSentEmailsForTesting();
  teachersStore.clear();
  subsStore.clear();
  eventsStore.clear();
  tokensStore.clear();
});

describe("Polar Payments & Automatic Customer Provisioning Integration", () => {
  // ─── Scenario 1: عميل جديد يشتري لأول مرة ──────────────────────────────────
  test("1. New customer first purchase provisions account, creates token, and sends activation email", async () => {
    const customerEmail = "new.teacher@example.com";
    const eventId = "evt_new_cust_001";
    const polarSubId = "sub_new_001";
    const polarCustId = "cus_new_001";

    const payload = {
      id: eventId,
      type: "subscription.created",
      data: {
        id: polarSubId,
        customer_id: polarCustId,
        product_id: VALID_PRODUCT_ID,
        amount: 2500, // $25.00
        currency: "USD",
        recurring_interval: "month",
        status: "active",
        started_at: new Date().toISOString(),
        current_period_start: new Date().toISOString(),
        current_period_end: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
        customer: {
          id: polarCustId,
          email: "  New.Teacher@Example.COM  ", // Needs trimming and lowercasing
          name: "أستاذ محمد فؤاد",
        },
        product: {
          id: VALID_PRODUCT_ID,
          name: "باقة نظامها الشهرية",
        },
      },
    };

    const result = await processPolarWebhookEvent(payload, eventId);

    expect(result.success).toBe(true);
    expect(result.provisioningCase).toBe("new_account");

    // 1. Check Teacher in DB
    const teacher = await Teacher.findOne({ email: customerEmail });
    expect(teacher).not.toBeNull();
    expect(teacher!.name).toBe("أستاذ محمد فؤاد");
    expect(teacher!.email).toBe(customerEmail);
    expect(teacher!.teacherCode).toMatch(/^NZM-/);
    expect(teacher!.is_active).toBe(false); // Pending activation!
    expect(teacher!.is_email_verified).toBe(false);
    expect(teacher!.provisioning_status).toBe("pending_activation");

    // 2. Check Subscription in DB
    const subscription = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subscription).not.toBeNull();
    expect(subscription!.userId?.toString()).toBe(teacher!._id.toString());
    expect(subscription!.status).toBe("active");
    expect(subscription!.amount).toBe(25);
    expect(subscription!.currency).toBe("USD");
    expect(subscription!.customerEmail).toBe(customerEmail);

    // 3. Check Activation Token
    const tokenDoc = await TeacherActivationToken.findOne({ email: customerEmail });
    expect(tokenDoc).not.toBeNull();
    expect(tokenDoc!.type).toBe("new_account_activation");
    expect(tokenDoc!.isUsed).toBe(false);

    // 4. Check Email was Sent
    const sentEmails = getSentEmailsForTesting();
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0].to).toBe(customerEmail);
    expect(sentEmails[0].html).toContain(tokenDoc!.token);
    expect(sentEmails[0].html).toContain("تفعيل الحساب");

    // 5. Customer activates their account by setting password
    const activationRes = await activateNewTeacherAccount({
      token: tokenDoc!.token,
      password: "MySecurePassword123!",
    });

    expect(activationRes.teacher.email).toBe(customerEmail);

    const activatedTeacher = await Teacher.findById(teacher!._id);
    expect(activatedTeacher!.is_active).toBe(true);
    expect(activatedTeacher!.is_email_verified).toBe(true);
    expect(activatedTeacher!.provisioning_status).toBe("active");
    expect(await activatedTeacher!.comparePassword("MySecurePassword123!")).toBe(true);

    // Token is marked as used
    const updatedToken = await TeacherActivationToken.findById(tokenDoc!._id);
    expect(updatedToken!.isUsed).toBe(true);
  });

  // ─── Scenario 2: عميل موجود يشتري بنفس البريد ──────────────────────────────
  test("2. Existing customer purchasing does not duplicate account and requires email ownership verification to link", async () => {
    const customerEmail = "existing.teacher@example.com";

    // Create existing teacher
    const existingTeacher = await Teacher.create({
      name: "الأستاذ القديم",
      email: customerEmail,
      password: "OriginalPassword123!",
      is_active: true,
      is_email_verified: true,
    });

    const originalTeacherCode = existingTeacher.teacherCode;
    const eventId = "evt_existing_cust_002";
    const polarSubId = "sub_exist_002";

    const payload = {
      id: eventId,
      type: "subscription.created",
      data: {
        id: polarSubId,
        customer_id: "cus_exist_002",
        product_id: VALID_PRODUCT_ID,
        amount: 2500,
        currency: "USD",
        status: "active",
        customer: {
          id: "cus_exist_002",
          email: customerEmail,
          name: "الأستاذ القديم المعدل",
        },
      },
    };

    const result = await processPolarWebhookEvent(payload, eventId);

    expect(result.success).toBe(true);
    expect(result.provisioningCase).toBe("existing_account");

    // 1. Verify NO duplicate teacher created
    const teacherCount = await Teacher.countDocuments({ email: customerEmail });
    expect(teacherCount).toBe(1);

    // 2. Verify password and teacherCode were NOT modified
    const teacherAfter = await Teacher.findOne({ email: customerEmail });
    expect(teacherAfter!.teacherCode).toBe(originalTeacherCode);
    expect(await teacherAfter!.comparePassword("OriginalPassword123!")).toBe(true);

    // 3. Verify Subscription is in pending_verification status (not linked blindly!)
    const subscription = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subscription!.status).toBe("pending_verification");

    // 4. Verify link token and email were sent
    const tokenDoc = await TeacherActivationToken.findOne({
      email: customerEmail,
      type: "link_subscription",
    });
    expect(tokenDoc).not.toBeNull();
    expect(tokenDoc!.isUsed).toBe(false);

    const sentEmails = getSentEmailsForTesting();
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0].html).toContain("تأكيد ربط الاشتراك");
    expect(sentEmails[0].html).toContain(tokenDoc!.token);

    // 5. Existing teacher verifies ownership via token link
    const linkRes = await linkSubscriptionToAccount({ token: tokenDoc!.token });
    expect(linkRes.teacher.email).toBe(customerEmail);

    const linkedSub = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(linkedSub!.status).toBe("active");
    expect(linkedSub!.userId?.toString()).toBe(existingTeacher._id.toString());
  });

  // ─── Scenario 3: العميل يغلق صفحة الدفع بعد الدفع ─────────────────────────
  test("3. Customer closes checkout return page, webhook provisions account independently", async () => {
    const customerEmail = "closed.page@example.com";
    const eventId = "evt_closed_page_003";

    const payload = {
      id: eventId,
      type: "subscription.created",
      data: {
        id: "sub_closed_003",
        customer_id: "cus_closed_003",
        product_id: VALID_PRODUCT_ID,
        amount: 3000,
        currency: "USD",
        status: "active",
        customer: {
          id: "cus_closed_003",
          email: customerEmail,
          name: "معلم أغلق الصفحة",
        },
      },
    };

    // Webhook executes in background
    await processPolarWebhookEvent(payload, eventId);

    const teacher = await Teacher.findOne({ email: customerEmail });
    expect(teacher).not.toBeNull();
    expect(teacher!.provisioning_status).toBe("pending_activation");

    // Activation email safely arrived in their inbox
    const sentEmails = getSentEmailsForTesting();
    expect(sentEmails.some((e) => e.to === customerEmail)).toBe(true);
  });

  // ─── Scenario 4: Polar يرسل Webhook مرتين (Idempotency) ───────────────────
  test("4. Duplicate webhook delivery is handled idempotently without duplicate records", async () => {
    const customerEmail = "idempotency.test@example.com";
    const eventId = "evt_duplicate_004";
    const polarSubId = "sub_dup_004";

    const payload = {
      id: eventId,
      type: "subscription.created",
      data: {
        id: polarSubId,
        customer_id: "cus_dup_004",
        product_id: VALID_PRODUCT_ID,
        amount: 2500,
        currency: "USD",
        status: "active",
        customer: {
          id: "cus_dup_004",
          email: customerEmail,
          name: "معلم التكرار",
        },
      },
    };

    // First arrival
    const firstCall = await processPolarWebhookEvent(payload, eventId);
    expect(firstCall.idempotent).toBeFalsy();

    // Second arrival (Polar retry)
    const secondCall = await processPolarWebhookEvent(payload, eventId);
    expect(secondCall.idempotent).toBe(true);

    // Verify database counts
    expect(await Teacher.countDocuments({ email: customerEmail })).toBe(1);
    expect(await Subscription.countDocuments({ polarSubscriptionId: polarSubId })).toBe(1);
    expect(await TeacherActivationToken.countDocuments({ email: customerEmail })).toBe(1);
    expect(getSentEmailsForTesting().length).toBe(1);
  });

  // ─── Scenario 5: Webhook يصل متأخرًا (Safe Success URL Polling) ────────────
  test("5. Success URL polls safely while webhook is delayed, then resolves when provisioned", async () => {
    const checkoutId = "chk_delayed_005";
    const customerEmail = "delayed@example.com";

    // Mock Polar API returning succeeded checkout before webhook has landed
    setMockPolarClient({
      checkouts: {
        get: async () => ({
          id: checkoutId,
          status: "succeeded",
          customer_email: customerEmail,
          subscription_id: "sub_delayed_005",
        }),
      },
    });

    // 1. Success page checks status before webhook arrives
    const preStatus = await getCheckoutProvisioningStatus(checkoutId);
    expect(preStatus.status).toBe("processing");

    // 2. Webhook arrives now
    await processPolarWebhookEvent({
      id: "evt_delayed_005",
      type: "subscription.created",
      data: {
        id: "sub_delayed_005",
        customer_id: "cus_delayed_005",
        product_id: VALID_PRODUCT_ID,
        amount: 2500,
        status: "active",
        customer: { email: customerEmail, name: "معلم تأخر الويب هوك" },
      },
    });

    // 3. Success page checks status again after webhook arrived
    const postStatus = await getCheckoutProvisioningStatus(checkoutId);
    expect(postStatus.status).toBe("completed_new_account");
    expect(postStatus.email).toBe(customerEmail);

    setMockPolarClient(null);
  });

  // ─── Scenario 6: فشل الدفع ────────────────────────────────────────────────
  test("6. Payment failure or expired checkout does not grant active access", async () => {
    const checkoutId = "chk_failed_006";

    setMockPolarClient({
      checkouts: {
        get: async () => ({
          id: checkoutId,
          status: "failed",
          customer_email: "fail@example.com",
        }),
      },
    });

    const status = await getCheckoutProvisioningStatus(checkoutId);
    expect(status.status).toBe("failed");
    expect(status.message).toContain("لم تكتمل");

    expect(await Teacher.countDocuments({ email: "fail@example.com" })).toBe(0);

    setMockPolarClient(null);
  });

  // ─── Scenario 7: إلغاء الاشتراك ───────────────────────────────────────────
  test("7. Subscription cancellation retains access until period end without deleting teacher", async () => {
    const customerEmail = "canceled.teacher@example.com";
    const polarSubId = "sub_cancel_007";
    const futurePeriodEnd = new Date(Date.now() + 20 * 24 * 3600 * 1000);

    const teacher = await Teacher.create({
      name: "معلم ألغى الاشتراك",
      email: customerEmail,
      password: "Password123!",
      is_active: true,
      subscription_expires_at: futurePeriodEnd,
      subscription: {
        status: SubscriptionStatus.Active,
        expires_at: futurePeriodEnd,
        students_limit: 500,
        storage_limit: 10,
      },
    });

    await Subscription.create({
      userId: teacher._id,
      polarCustomerId: "cus_cancel_007",
      polarSubscriptionId: polarSubId,
      polarProductId: VALID_PRODUCT_ID,
      customerEmail,
      status: "active",
      amount: 25,
      currentPeriodEnd: futurePeriodEnd,
      cancelAtPeriodEnd: false,
    });

    // Webhook subscription.canceled arrives
    await processPolarWebhookEvent({
      id: "evt_cancel_007",
      type: "subscription.canceled",
      data: {
        id: polarSubId,
        cancel_at_period_end: true,
        canceled_at: new Date().toISOString(),
      },
    });

    const subAfter = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subAfter!.status).toBe("canceled");
    expect(subAfter!.cancelAtPeriodEnd).toBe(true);

    // Teacher still exists and access remains until period end
    const teacherAfter = await Teacher.findById(teacher._id);
    expect(teacherAfter).not.toBeNull();
    expect(teacherAfter!.is_active).toBe(true);
  });

  // ─── Scenario 8: تجديد الاشتراك ───────────────────────────────────────────
  test("8. Subscription renewal extends currentPeriodEnd and teacher expiration", async () => {
    const polarSubId = "sub_renew_008";
    const oldEnd = new Date(Date.now() + 1 * 24 * 3600 * 1000);
    const newEnd = new Date(Date.now() + 31 * 24 * 3600 * 1000);

    const teacher = await Teacher.create({
      name: "معلم التجديد",
      email: "renew@example.com",
      password: "Password123!",
      is_active: true,
      subscription_expires_at: oldEnd,
    });

    await Subscription.create({
      userId: teacher._id,
      polarCustomerId: "cus_renew_008",
      polarSubscriptionId: polarSubId,
      polarProductId: VALID_PRODUCT_ID,
      customerEmail: "renew@example.com",
      status: "active",
      amount: 25,
      currentPeriodEnd: oldEnd,
      cancelAtPeriodEnd: false,
    });

    // Webhook subscription.updated arrives with new period
    await processPolarWebhookEvent({
      id: "evt_renew_008",
      type: "subscription.updated",
      data: {
        id: polarSubId,
        status: "active",
        current_period_end: newEnd.toISOString(),
      },
    });

    const subAfter = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subAfter!.currentPeriodEnd?.getTime()).toBe(newEnd.getTime());

    const teacherAfter = await Teacher.findById(teacher._id);
    expect(teacherAfter!.subscription_expires_at?.getTime()).toBe(newEnd.getTime());
  });

  // ─── Scenario 9: Refund (استرداد الدفع) ────────────────────────────────────
  test("9. Refund revokes active access while preserving teacher account and data", async () => {
    const polarSubId = "sub_refund_009";

    const teacher = await Teacher.create({
      name: "معلم استرد المبلغ",
      email: "refund@example.com",
      password: "Password123!",
      is_active: true,
      subscription: {
        status: SubscriptionStatus.Active,
        students_limit: 500,
        storage_limit: 10,
      },
    });

    await Subscription.create({
      userId: teacher._id,
      polarCustomerId: "cus_refund_009",
      polarSubscriptionId: polarSubId,
      polarProductId: VALID_PRODUCT_ID,
      customerEmail: "refund@example.com",
      status: "active",
      amount: 25,
      cancelAtPeriodEnd: false,
    });

    // Refund event arrives
    await processPolarWebhookEvent({
      id: "evt_refund_009",
      type: "order.refunded",
      data: {
        id: "ord_refund_009",
        subscription_id: polarSubId,
      },
    });

    const subAfter = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subAfter!.status).toBe("refunded");

    // Teacher account is preserved (NOT deleted) but inactive
    const teacherAfter = await Teacher.findById(teacher._id);
    expect(teacherAfter).not.toBeNull();
    expect(teacherAfter!.is_active).toBe(false);
  });

  // ─── Scenario 10: Dispute (نزاع بنكي) ──────────────────────────────────────
  test("10. Chargeback / Dispute event marks subscription disputed and freezes access", async () => {
    const polarSubId = "sub_dispute_010";

    const teacher = await Teacher.create({
      name: "معلم نزاع",
      email: "dispute@example.com",
      password: "Password123!",
      is_active: true,
    });

    await Subscription.create({
      userId: teacher._id,
      polarCustomerId: "cus_dispute_010",
      polarSubscriptionId: polarSubId,
      polarProductId: VALID_PRODUCT_ID,
      customerEmail: "dispute@example.com",
      status: "active",
      amount: 25,
      cancelAtPeriodEnd: false,
    });

    await processPolarWebhookEvent({
      id: "evt_dispute_010",
      type: "dispute.created",
      data: {
        id: "disp_010",
        subscription_id: polarSubId,
      },
    });

    const subAfter = await Subscription.findOne({ polarSubscriptionId: polarSubId });
    expect(subAfter!.status).toBe("disputed");

    const teacherAfter = await Teacher.findById(teacher._id);
    expect(teacherAfter!.is_active).toBe(false);
  });

  // ─── Scenario 11: محاولة تزوير Success URL ─────────────────────────────────
  test("11. Attempting to forge Success URL does not grant access", async () => {
    setMockPolarClient({
      checkouts: {
        get: async () => null, // Non-existent checkout
      },
    });

    const fakeStatus = await getCheckoutProvisioningStatus("fake_checkout_hacker");
    expect(fakeStatus.status).toBe("processing"); // or failed, never completed_linked

    expect(await Teacher.countDocuments({})).toBe(0);
    expect(await Subscription.countDocuments({})).toBe(0);

    setMockPolarClient(null);
  });

  // ─── Scenario 12: محاولة ربط اشتراك دون إثبات ملكية البريد ─────────────────
  test("12. Attempting to link subscription without valid or expired email verification token fails", async () => {
    // 1. Invalid token
    await expect(
      linkSubscriptionToAccount({ token: "totally_invalid_token" })
    ).rejects.toThrow("رابط التأكيد غير صالح");

    // 2. Expired token
    const teacher = await Teacher.create({
      name: "معلم توكن منتهي",
      email: "expired@example.com",
      password: "Password123!",
    });

    const expiredToken = await TeacherActivationToken.create({
      token: "expired_token_123",
      teacherId: teacher._id,
      polarSubscriptionId: "sub_exp_012",
      email: "expired@example.com",
      type: "link_subscription",
      expiresAt: new Date(Date.now() - 1000), // Expired 1 second ago
      isUsed: false,
    });

    await expect(
      linkSubscriptionToAccount({ token: expiredToken.token })
    ).rejects.toThrow("انتهت صلاحية");
  });

  // ─── Scenario 13: التحقق من توقيع الويب هوك (Webhook Signature Verification) ─
  test("13. Webhook signature verification validates authenticity and rejects tampering", async () => {
    const rawBody = JSON.stringify({
      id: "evt_sig_013",
      type: "subscription.created",
      data: { id: "sub_sig_013" },
    });

    // 1. Generate valid signature
    const validHeaders = generateTestWebhookHeaders(rawBody, TEST_SECRET);
    const validated = await validatePolarWebhook(rawBody, validHeaders, TEST_SECRET);
    expect(validated.type).toBe("subscription.created");

    // 2. Tampered body should fail verification
    const tamperedBody = rawBody + " ";
    await expect(
      validatePolarWebhook(tamperedBody, validHeaders, TEST_SECRET)
    ).rejects.toThrow(webhooks.PolarWebhookVerificationError);

    // 3. Forged signature should fail
    const invalidHeaders = { ...validHeaders, "webhook-signature": "v1,tampered_signature" };
    await expect(
      validatePolarWebhook(rawBody, invalidHeaders, TEST_SECRET)
    ).rejects.toThrow(webhooks.PolarWebhookVerificationError);
  });
});
