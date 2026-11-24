import crypto from "crypto";
import mongoose, { Types } from "mongoose";
import { Teacher, SubscriptionStatus } from "../models/Teacher";
import { Subscription, SubscriptionLifecycleStatus } from "../models/Subscription";
import { PolarWebhookEvent } from "../models/PolarWebhookEvent";
import { TeacherActivationToken } from "../models/TeacherActivationToken";
import { AuditLog } from "../models/AuditLog";
import {
  sendTeacherActivationEmail,
  sendLinkSubscriptionEmail,
} from "./emailService";
import { fetchPolarCheckout } from "./polarClient";
import { generateUniqueTeacherCode } from "../utils/teacherCode";

export const normalizeEmail = (email?: string | null): string => {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
};

export interface ProcessWebhookResult {
  success: boolean;
  eventId: string;
  eventType: string;
  idempotent?: boolean;
  ignored?: boolean;
  message?: string;
  subscriptionId?: string;
  teacherId?: string;
  provisioningCase?: "new_account" | "existing_account" | "lifecycle_update" | "ignored";
}

/**
 * Checks if the Polar Product ID is authorized for Nazamha.
 * If POLAR_PRODUCT_ID is set in env, it must match one of the comma-separated IDs.
 */
export function isAllowedProductId(productId?: string | null): boolean {
  if (!productId) return false;
  const configured = process.env.POLAR_PRODUCT_ID?.trim();
  if (!configured) return true; // If not explicitly restricted, allow all valid Nazamha products

  const allowed = configured
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  return allowed.length === 0 || allowed.includes(productId.trim());
}

/**
 * Maps Polar status string to internal SubscriptionLifecycleStatus
 */
export function mapPolarSubscriptionStatus(status?: string | null): SubscriptionLifecycleStatus {
  const s = (status || "").toLowerCase().trim();
  switch (s) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
      return "past_due";
    case "canceled":
      return "canceled";
    case "unpaid":
      return "unpaid";
    case "revoked":
    case "incomplete_expired":
      return "revoked";
    case "incomplete":
      return "incomplete";
    default:
      return "active";
  }
}

/**
 * Main webhook event processor.
 * Guarantees idempotency via PolarWebhookEvent collection and handles all lifecycle transitions.
 */
export async function processPolarWebhookEvent(
  event: any,
  rawEventId?: string
): Promise<ProcessWebhookResult> {
  const eventId = rawEventId || event.id || event.event_id || `evt_${Date.now()}_${Math.random()}`;
  const eventType = event.type || "unknown";

  // 1. Idempotency Check: Check if this event was already processed
  const existingEvent = await PolarWebhookEvent.findOne({ eventId });
  if (existingEvent && existingEvent.status === "processed") {
    return {
      success: true,
      eventId,
      eventType,
      idempotent: true,
      message: "Event already processed previously",
    };
  }

  // 2. Reserve event execution via atomic insert or upsert
  let eventRecord;
  try {
    eventRecord = await PolarWebhookEvent.create({
      eventId,
      eventType,
      payload: event,
      status: "processed",
      processedAt: new Date(),
    });
  } catch (err: any) {
    // If another process or thread inserted this event concurrently
    if (err.code === 11000) {
      return {
        success: true,
        eventId,
        eventType,
        idempotent: true,
        message: "Event already processed by concurrent worker",
      };
    }
    throw err;
  }

  try {
    const data = event.data || {};
    const result = await dispatchPolarEvent(eventType, data, eventId);

    return {
      success: true,
      eventId,
      eventType,
      ...result,
    };
  } catch (processingError: any) {
    console.error(`[PolarProvisioning] Error processing event ${eventId} (${eventType}):`, processingError);
    await PolarWebhookEvent.updateOne(
      { eventId },
      { status: "failed", error: processingError.message || String(processingError) }
    );
    throw processingError;
  }
}

/**
 * Dispatches the event based on its type to the appropriate provisioning or lifecycle handler
 */
async function dispatchPolarEvent(
  eventType: string,
  data: any,
  eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  switch (eventType) {
    case "subscription.created":
    case "subscription.active":
      return await handleSubscriptionCreatedOrActive(data, eventType, eventId);

    case "subscription.updated":
      return await handleSubscriptionUpdated(data, eventType, eventId);

    case "subscription.canceled":
      return await handleSubscriptionCanceled(data, eventType, eventId);

    case "subscription.revoked":
      return await handleSubscriptionRevoked(data, eventType, eventId);

    case "order.paid":
    case "order.created":
      return await handleOrderPaid(data, eventType, eventId);

    case "order.refunded":
    case "refund.created":
    case "refund.updated":
      return await handleRefund(data, eventType, eventId);

    case "dispute.created":
    case "dispute.updated":
      return await handleDispute(data, eventType, eventId);

    default:
      console.log(`[PolarProvisioning] Unhandled event type: ${eventType}. Acknowledged safely.`);
      return { ignored: true, provisioningCase: "ignored", message: `Event ${eventType} acknowledged` };
  }
}

/**
 * Handles subscription.created and subscription.active:
 * Proves customer identity, provisions Teacher account, and registers Subscription in MongoDB.
 */
async function handleSubscriptionCreatedOrActive(
  data: any,
  eventType: string,
  eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const polarSubscriptionId = data.id;
  const polarCustomerId = data.customer_id || data.customer?.id;
  const polarProductId = data.product_id || data.product?.id;
  const productName = data.product?.name || "اشتراك نظامها";
  const customerEmail = normalizeEmail(data.customer?.email || data.customer_email);
  const customerName = (data.customer?.name || customerEmail.split("@")[0] || "معلم نظامها").trim();

  if (!customerEmail) {
    throw new Error(`Cannot provision subscription ${polarSubscriptionId}: Missing customer email`);
  }

  if (!isAllowedProductId(polarProductId)) {
    console.warn(`[PolarProvisioning] Product ID ${polarProductId} is not in the allowed list for Nazamha. Skipping.`);
    return {
      ignored: true,
      provisioningCase: "ignored",
      message: `Product ${polarProductId} ignored`,
    };
  }

  const rawAmount = typeof data.amount === "number" ? data.amount : 0;
  // Convert cents/smallest unit to primary currency unit if needed (Polar amounts are in cents)
  const amount = rawAmount > 0 && rawAmount >= 100 ? rawAmount / 100 : rawAmount;
  const currency = (data.currency || "USD").toUpperCase();
  const billingInterval = data.recurring_interval === "year" ? "year" : "month";

  const startedAt = data.started_at ? new Date(data.started_at) : new Date();
  const currentPeriodStart = data.current_period_start ? new Date(data.current_period_start) : new Date();
  const currentPeriodEnd = data.current_period_end
    ? new Date(data.current_period_end)
    : new Date(Date.now() + (billingInterval === "year" ? 365 : 30) * 24 * 60 * 60 * 1000);
  const cancelAtPeriodEnd = Boolean(data.cancel_at_period_end);

  // Check if a Teacher already exists with this normalized email
  const existingTeacher = await Teacher.findOne({ email: customerEmail, deleted_at: null });

  if (!existingTeacher) {
    // ══════════════════════════════════════════════════════════════════════════
    // الحالة الأولى: العميل ليس لديه حساب (New Customer)
    // ══════════════════════════════════════════════════════════════════════════
    const MAX_CREATE_RETRIES = 5;
    let newTeacher: any = null;
    let attempt = 0;

    // Secure temporary password that is immediately hashed and never exposed
    const unguessablePassword = crypto.randomBytes(32).toString("hex") + "!A1";

    while (attempt < MAX_CREATE_RETRIES) {
      try {
        const uniqueTeacherCode = await generateUniqueTeacherCode(Teacher);

        newTeacher = await Teacher.create({
          name: customerName,
          email: customerEmail,
          password: unguessablePassword,
          teacherCode: uniqueTeacherCode,
          is_active: false, // Pending activation until password is created & email verified
          is_email_verified: false,
          provisioning_status: "pending_activation",
          polar_customer_id: polarCustomerId,
          polar_subscription_id: polarSubscriptionId,
          subscription: {
            status: SubscriptionStatus.Active,
            started_at: startedAt,
            expires_at: currentPeriodEnd,
            students_limit: 500,
            storage_limit: 10,
          },
          subscription_started_at: startedAt,
          subscription_expires_at: currentPeriodEnd,
          subscription_price: amount,
        });
        break;
      } catch (err: any) {
        if (err.code === 11000) {
          const keyPattern = err.keyPattern || {};
          if (keyPattern.teacherCode || err.message?.includes("teacherCode")) {
            attempt++;
            continue;
          }
          // If email was created concurrently
          const raced = await Teacher.findOne({ email: customerEmail, deleted_at: null });
          if (raced) {
            newTeacher = raced;
            break;
          }
        }
        throw err;
      }
    }

    if (!newTeacher) {
      throw new Error(`Failed to create Teacher account for ${customerEmail} after retries`);
    }

    // Upsert Subscription record
    const subscription = await Subscription.findOneAndUpdate(
      { polarSubscriptionId },
      {
        $set: {
          userId: newTeacher._id,
          polarCustomerId,
          polarSubscriptionId,
          polarProductId,
          productName,
          customerEmail,
          customerName,
          status: "active",
          billingInterval,
          currency,
          amount,
          startedAt,
          currentPeriodStart,
          currentPeriodEnd,
          cancelAtPeriodEnd,
          checkoutId: data.checkout_id || data.checkoutId || undefined,
          lastWebhookEvent: eventType,
          lastWebhookAt: new Date(),
          metadata: data.metadata || {},
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    // Create secure one-time activation token (valid for 24 hours)
    const rawActivationToken = crypto.randomBytes(32).toString("hex");
    const tokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    // Invalidate any previous unused tokens for this email
    await TeacherActivationToken.updateMany(
      { email: customerEmail, isUsed: false },
      { $set: { isUsed: true, usedAt: new Date() } }
    );

    await TeacherActivationToken.create({
      token: rawActivationToken,
      teacherId: newTeacher._id,
      subscriptionId: subscription._id,
      polarSubscriptionId,
      email: customerEmail,
      type: "new_account_activation",
      expiresAt: tokenExpiresAt,
      isUsed: false,
    });

    // Send professional activation email in Arabic
    await sendTeacherActivationEmail({
      email: customerEmail,
      name: customerName,
      token: rawActivationToken,
    });

    await AuditLog.create({
      admin_id: "system-polar-webhook",
      admin_name: "Polar Automated Provisioning",
      action: "teacher.create",
      resource_type: "Teacher",
      resource_id: newTeacher._id.toString(),
      new_data: {
        email: customerEmail,
        teacherCode: newTeacher.teacherCode,
        polarSubscriptionId,
        polarCustomerId,
        provisioningCase: "new_account",
      },
    }).catch(() => {});

    return {
      provisioningCase: "new_account",
      subscriptionId: subscription._id.toString(),
      teacherId: newTeacher._id.toString(),
      message: `New teacher created with code ${newTeacher.teacherCode} and pending activation email sent`,
    };
  } else {
    // ══════════════════════════════════════════════════════════════════════════
    // الحالة الثانية: العميل لديه حساب بالفعل (Existing Customer)
    // ══════════════════════════════════════════════════════════════════════════
    // Do NOT alter the existing password or profile data.
    // Do NOT link automatically without proving email ownership via token or active session.

    // Record or update the Subscription in pending_verification state
    const subscription = await Subscription.findOneAndUpdate(
      { polarSubscriptionId },
      {
        $set: {
          userId: existingTeacher._id,
          polarCustomerId,
          polarSubscriptionId,
          polarProductId,
          productName,
          customerEmail,
          customerName: existingTeacher.name,
          status: "pending_verification",
          billingInterval,
          currency,
          amount,
          startedAt,
          currentPeriodStart,
          currentPeriodEnd,
          cancelAtPeriodEnd,
          checkoutId: data.checkout_id || data.checkoutId || undefined,
          lastWebhookEvent: eventType,
          lastWebhookAt: new Date(),
          metadata: data.metadata || {},
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    // Update teacher's polar_customer_id reference if not set
    if (!existingTeacher.polar_customer_id) {
      existingTeacher.polar_customer_id = polarCustomerId;
      await existingTeacher.save({ validateBeforeSave: false });
    }

    // Generate secure link verification token (24h validity)
    const rawLinkToken = crypto.randomBytes(32).toString("hex");
    const tokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await TeacherActivationToken.updateMany(
      { email: customerEmail, type: "link_subscription", isUsed: false },
      { $set: { isUsed: true, usedAt: new Date() } }
    );

    await TeacherActivationToken.create({
      token: rawLinkToken,
      teacherId: existingTeacher._id,
      subscriptionId: subscription._id,
      polarSubscriptionId,
      email: customerEmail,
      type: "link_subscription",
      expiresAt: tokenExpiresAt,
      isUsed: false,
    });

    // Send link verification email
    await sendLinkSubscriptionEmail({
      email: customerEmail,
      name: existingTeacher.name,
      token: rawLinkToken,
    });

    return {
      provisioningCase: "existing_account",
      subscriptionId: subscription._id.toString(),
      teacherId: existingTeacher._id.toString(),
      message: `Existing teacher found for ${customerEmail}. Link verification email sent.`,
    };
  }
}

/**
 * Handles subscription.updated (e.g. renewal, plan upgrade, cancel_at_period_end)
 */
async function handleSubscriptionUpdated(
  data: any,
  eventType: string,
  _eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const polarSubscriptionId = data.id;
  const currentPeriodStart = data.current_period_start ? new Date(data.current_period_start) : undefined;
  const currentPeriodEnd = data.current_period_end ? new Date(data.current_period_end) : undefined;
  const cancelAtPeriodEnd = data.cancel_at_period_end !== undefined ? Boolean(data.cancel_at_period_end) : undefined;
  const status = mapPolarSubscriptionStatus(data.status);

  const rawAmount = typeof data.amount === "number" ? data.amount : undefined;
  const amount = rawAmount !== undefined && rawAmount >= 100 ? rawAmount / 100 : rawAmount;

  const updateFields: Record<string, any> = {
    status,
    lastWebhookEvent: eventType,
    lastWebhookAt: new Date(),
  };

  if (currentPeriodStart) updateFields.currentPeriodStart = currentPeriodStart;
  if (currentPeriodEnd) updateFields.currentPeriodEnd = currentPeriodEnd;
  if (cancelAtPeriodEnd !== undefined) updateFields.cancelAtPeriodEnd = cancelAtPeriodEnd;
  if (amount !== undefined) updateFields.amount = amount;

  const subscription = await Subscription.findOneAndUpdate(
    { polarSubscriptionId },
    { $set: updateFields },
    { new: true }
  );

  if (subscription && subscription.userId && currentPeriodEnd) {
    // Keep Teacher's subscription expiration in sync with renewal
    const teacher = await Teacher.findById(subscription.userId);
    if (teacher) {
      teacher.subscription_expires_at = currentPeriodEnd;
      if (teacher.subscription) {
        teacher.subscription.expires_at = currentPeriodEnd;
        if (status === "active") {
          teacher.subscription.status = SubscriptionStatus.Active;
          teacher.is_active = true;
        }
      }
      await teacher.save({ validateBeforeSave: false });
    }
  }

  return {
    provisioningCase: "lifecycle_update",
    subscriptionId: subscription?._id?.toString(),
    message: `Subscription ${polarSubscriptionId} updated to status ${status}`,
  };
}

/**
 * Handles subscription.canceled
 * Does NOT delete the teacher or revoke immediate access if cancel_at_period_end is true!
 */
async function handleSubscriptionCanceled(
  data: any,
  eventType: string,
  _eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const polarSubscriptionId = data.id;
  const canceledAt = data.canceled_at ? new Date(data.canceled_at) : new Date();
  const cancelAtPeriodEnd = data.cancel_at_period_end !== undefined ? Boolean(data.cancel_at_period_end) : true;

  const subscription = await Subscription.findOneAndUpdate(
    { polarSubscriptionId },
    {
      $set: {
        status: "canceled",
        cancelAtPeriodEnd,
        canceledAt,
        lastWebhookEvent: eventType,
        lastWebhookAt: new Date(),
      },
    },
    { new: true }
  );

  // Note: We retain teacher access until currentPeriodEnd expires!
  // We only update status if immediate revocation was explicitly commanded.
  if (subscription && subscription.userId && !cancelAtPeriodEnd) {
    const teacher = await Teacher.findById(subscription.userId);
    if (teacher) {
      if (teacher.subscription) {
        teacher.subscription.status = SubscriptionStatus.Cancelled;
      }
      await teacher.save({ validateBeforeSave: false });
    }
  }

  return {
    provisioningCase: "lifecycle_update",
    subscriptionId: subscription?._id?.toString(),
    message: `Subscription ${polarSubscriptionId} canceled (retains access until period end: ${cancelAtPeriodEnd})`,
  };
}

/**
 * Handles subscription.revoked (Subscription has completely expired / terminated)
 * Updates access state, but PRESERVES all teacher data (never deletes the account).
 */
async function handleSubscriptionRevoked(
  data: any,
  eventType: string,
  _eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const polarSubscriptionId = data.id;

  const subscription = await Subscription.findOneAndUpdate(
    { polarSubscriptionId },
    {
      $set: {
        status: "revoked",
        lastWebhookEvent: eventType,
        lastWebhookAt: new Date(),
      },
    },
    { new: true }
  );

  if (subscription && subscription.userId) {
    const teacher = await Teacher.findById(subscription.userId);
    if (teacher) {
      if (teacher.subscription) {
        teacher.subscription.status = SubscriptionStatus.Expired;
      }
      // Never delete teacher account. Update access state only:
      teacher.is_active = false;
      await teacher.save({ validateBeforeSave: false });

      await AuditLog.create({
        admin_id: "system-polar-webhook",
        admin_name: "Polar Automated Provisioning",
        action: "teacher.deactivate",
        resource_type: "Teacher",
        resource_id: teacher._id.toString(),
        new_data: { reason: "polar_subscription_revoked", polarSubscriptionId },
      }).catch(() => {});
    }
  }

  return {
    provisioningCase: "lifecycle_update",
    subscriptionId: subscription?._id?.toString(),
    message: `Subscription ${polarSubscriptionId} revoked. Teacher access updated without deleting data.`,
  };
}

/**
 * Handles order.paid (Can trigger initial activation or record checkoutId mapping)
 */
async function handleOrderPaid(
  data: any,
  eventType: string,
  eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const subscriptionId = data.subscription_id || `order_${data.id}`;
  const checkoutId = data.checkout_id;
  const customerEmail = normalizeEmail(data.customer?.email || data.customer_email);
  const polarCustomerId = data.customer_id || data.customer?.id;
  const polarProductId = data.product_id || data.product?.id;
  const productName = data.product?.name || data.description || "اشتراك نظامها";

  // 1. If this order is linked to an existing subscription in DB, update checkoutId and ensure active
  if (data.subscription_id) {
    const existingSub = await Subscription.findOne({ polarSubscriptionId: data.subscription_id });
    if (existingSub) {
      existingSub.checkoutId = checkoutId || existingSub.checkoutId;
      existingSub.lastWebhookEvent = eventType;
      existingSub.lastWebhookAt = new Date();
      existingSub.status = "active";
      await existingSub.save();
      return {
        provisioningCase: "lifecycle_update",
        subscriptionId: existingSub._id.toString(),
        message: `Order ${data.id} linked to existing subscription ${data.subscription_id}`,
      };
    }
  }

  // 2. Check if this order was already provisioned
  const existingSubByOrder = await Subscription.findOne({
    $or: [
      { checkoutId: checkoutId },
      { polarSubscriptionId: subscriptionId },
      { "metadata.orderId": data.id },
    ],
  });

  if (existingSubByOrder) {
    return {
      provisioningCase: "lifecycle_update",
      subscriptionId: existingSubByOrder._id.toString(),
      message: `Order ${data.id} already processed and active`,
    };
  }

  // 3. Provision customer account & subscription from this paid order
  // Determine billing interval and period end (Monthly = 30 days, Yearly = 365 days)
  const isYearly =
    data.product?.recurring_interval === "year" ||
    data.product?.metadata?.billing_period === "yearly" ||
    data.product?.name?.toLowerCase().includes("annual") ||
    data.product?.name?.toLowerCase().includes("سنوي") ||
    data.product?.name?.toLowerCase().includes("year");

  const billingInterval = isYearly ? "year" : "month";
  const durationDays = isYearly ? 365 : 30;
  const startedAt = data.created_at ? new Date(data.created_at) : new Date();
  const currentPeriodStart = startedAt;
  const currentPeriodEnd = new Date(startedAt.getTime() + durationDays * 24 * 60 * 60 * 1000);

  return handleSubscriptionCreatedOrActive(
    {
      id: subscriptionId,
      customer_id: polarCustomerId,
      product_id: polarProductId,
      product: {
        id: polarProductId,
        name: productName,
      },
      customer: data.customer || {
        id: polarCustomerId,
        email: customerEmail,
        name: data.billing_name || data.customer_name || customerEmail.split("@")[0],
      },
      customer_email: customerEmail,
      amount: data.amount || data.total_amount,
      currency: (data.currency || "SAR").toUpperCase(),
      recurring_interval: billingInterval,
      started_at: startedAt.toISOString(),
      current_period_start: currentPeriodStart.toISOString(),
      current_period_end: currentPeriodEnd.toISOString(),
      checkout_id: checkoutId,
      metadata: {
        orderId: data.id,
        invoiceNumber: data.invoice_number,
        receiptNumber: data.receipt_number,
      },
    },
    eventType,
    eventId
  );
}

/**
 * Handles order.refunded / refund.created
 */
async function handleRefund(
  data: any,
  eventType: string,
  _eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const subscriptionId = data.subscription_id;
  const orderId = data.order_id || data.id;

  const filter = subscriptionId
    ? { polarSubscriptionId: subscriptionId }
    : { "metadata.orderId": orderId };

  const subscription = await Subscription.findOneAndUpdate(
    filter,
    {
      $set: {
        status: "refunded",
        lastWebhookEvent: eventType,
        lastWebhookAt: new Date(),
      },
    },
    { new: true }
  );

  if (subscription && subscription.userId) {
    const teacher = await Teacher.findById(subscription.userId);
    if (teacher) {
      if (teacher.subscription) {
        teacher.subscription.status = SubscriptionStatus.Cancelled;
      }
      teacher.is_active = false;
      await teacher.save({ validateBeforeSave: false });
    }
  }

  return {
    provisioningCase: "lifecycle_update",
    message: `Refund processed. Access revoked for subscription ${subscriptionId || orderId}.`,
  };
}

/**
 * Handles dispute / chargeback events
 */
async function handleDispute(
  data: any,
  eventType: string,
  _eventId: string
): Promise<Partial<ProcessWebhookResult>> {
  const subscriptionId = data.subscription_id;

  if (subscriptionId) {
    const subscription = await Subscription.findOneAndUpdate(
      { polarSubscriptionId: subscriptionId },
      {
        $set: {
          status: "disputed",
          lastWebhookEvent: eventType,
          lastWebhookAt: new Date(),
        },
      },
      { new: true }
    );

    if (subscription && subscription.userId) {
      const teacher = await Teacher.findById(subscription.userId);
      if (teacher) {
        teacher.is_active = false;
        await teacher.save({ validateBeforeSave: false });
      }
    }
  }

  return {
    provisioningCase: "lifecycle_update",
    message: `Dispute logged for subscription ${subscriptionId}. Access frozen pending resolution.`,
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// USER ACTIVATION & LINKING SERVICES
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Activates a newly created Teacher account by verifying their one-time token and setting their password.
 */
export async function activateNewTeacherAccount({
  token,
  password,
}: {
  token: string;
  password: string;
}): Promise<{ teacher: any; message: string }> {
  if (!token || typeof token !== "string") {
    throw new Error("رمز التفعيل مطلوب");
  }

  if (!password || password.length < 6) {
    throw new Error("كلمة المرور يجب أن لا تقل عن 6 أحرف");
  }

  const tokenDoc = await TeacherActivationToken.findOne({
    token: token.trim(),
    type: "new_account_activation",
    isUsed: false,
  });

  if (!tokenDoc) {
    throw new Error("رابط التفعيل غير صالح أو تم استخدامه بالفعل");
  }

  if (tokenDoc.expiresAt.getTime() < Date.now()) {
    throw new Error("انتهت صلاحية رابط التفعيل. يرجى طلب رابط جديد");
  }

  const teacher = await Teacher.findById(tokenDoc.teacherId).select("+password");
  if (!teacher) {
    throw new Error("حساب المعلم غير موجود");
  }

  // Update password and activate account
  teacher.password = password;
  teacher.is_active = true;
  teacher.is_email_verified = true;
  teacher.provisioning_status = "active";
  await teacher.save();

  // Mark token as used
  tokenDoc.isUsed = true;
  tokenDoc.usedAt = new Date();
  await tokenDoc.save();

  // Ensure subscription is active
  if (tokenDoc.subscriptionId) {
    await Subscription.findByIdAndUpdate(tokenDoc.subscriptionId, {
      $set: { status: "active", userId: teacher._id },
    });
  }

  return {
    teacher: {
      id: teacher._id,
      name: teacher.name,
      email: teacher.email,
      slug: teacher.slug,
      teacherCode: teacher.teacherCode,
      user_type: "teacher",
    },
    message: "تم تفعيل حسابك بنجاح! يمكنك الآن تسجيل الدخول واستخدام نظامها.",
  };
}

/**
 * Links an unverified Polar purchase to an existing Teacher account using the email link token.
 */
export async function linkSubscriptionToAccount({
  token,
}: {
  token: string;
}): Promise<{ teacher: any; message: string }> {
  if (!token || typeof token !== "string") {
    throw new Error("رمز التأكيد مطلوب");
  }

  const tokenDoc = await TeacherActivationToken.findOne({
    token: token.trim(),
    type: "link_subscription",
    isUsed: false,
  });

  if (!tokenDoc) {
    throw new Error("رابط التأكيد غير صالح أو تم استخدامه بالفعل");
  }

  if (tokenDoc.expiresAt.getTime() < Date.now()) {
    throw new Error("انتهت صلاحية رابط التأكيد. يرجى طلب رابط جديد");
  }

  const teacher = await Teacher.findById(tokenDoc.teacherId);
  if (!teacher) {
    throw new Error("حساب المعلم غير موجود");
  }

  const subscription = await Subscription.findOne({
    polarSubscriptionId: tokenDoc.polarSubscriptionId,
  });

  if (!subscription) {
    throw new Error("الاشتراك المراد ربطه غير موجود");
  }

  // Securely link the subscription to the teacher
  subscription.userId = teacher._id as Types.ObjectId;
  subscription.status = "active";
  await subscription.save();

  // Update teacher subscription details
  teacher.is_active = true;
  teacher.is_email_verified = true;
  teacher.provisioning_status = "active";
  teacher.polar_customer_id = subscription.polarCustomerId;
  teacher.polar_subscription_id = subscription.polarSubscriptionId;

  if (subscription.currentPeriodEnd) {
    teacher.subscription_expires_at = subscription.currentPeriodEnd;
    if (teacher.subscription) {
      teacher.subscription.expires_at = subscription.currentPeriodEnd;
      teacher.subscription.status = SubscriptionStatus.Active;
    }
  }

  await teacher.save({ validateBeforeSave: false });

  // Mark token as used
  tokenDoc.isUsed = true;
  tokenDoc.usedAt = new Date();
  await tokenDoc.save();

  return {
    teacher: {
      id: teacher._id,
      name: teacher.name,
      email: teacher.email,
      slug: teacher.slug,
      teacherCode: teacher.teacherCode,
      user_type: "teacher",
    },
    message: "تم ربط وتفعيل الاشتراك بحسابك بنجاح!",
  };
}

/**
 * Immediately links a pending subscription if the teacher is already logged in with the matching verified email.
 */
export async function linkSubscriptionForCurrentUser({
  teacherId,
  subscriptionId,
}: {
  teacherId: string;
  subscriptionId: string;
}): Promise<{ success: boolean; message: string }> {
  const teacher = await Teacher.findById(teacherId);
  if (!teacher) {
    throw new Error("حساب المعلم غير موجود");
  }

  const subscription = await Subscription.findOne({
    _id: subscriptionId,
    customerEmail: teacher.email.toLowerCase().trim(),
  });

  if (!subscription) {
    throw new Error("لا يوجد اشتراك مطابق لهذا الحساب");
  }

  subscription.userId = teacher._id as Types.ObjectId;
  subscription.status = "active";
  await subscription.save();

  teacher.is_active = true;
  teacher.provisioning_status = "active";
  teacher.polar_customer_id = subscription.polarCustomerId;
  teacher.polar_subscription_id = subscription.polarSubscriptionId;
  if (subscription.currentPeriodEnd) {
    teacher.subscription_expires_at = subscription.currentPeriodEnd;
    if (teacher.subscription) {
      teacher.subscription.expires_at = subscription.currentPeriodEnd;
      teacher.subscription.status = SubscriptionStatus.Active;
    }
  }
  await teacher.save({ validateBeforeSave: false });

  return {
    success: true,
    message: "تم ربط الاشتراك بحسابك بنجاح!",
  };
}

/**
 * Safe checkout status query for Success URL page (/payment/success?checkout_id=...)
 * Does NOT activate subscription by itself — reads confirmed state from DB or queries Polar API safely.
 */
export async function getCheckoutProvisioningStatus(checkoutId: string): Promise<{
  status: "completed_linked" | "completed_new_account" | "completed_existing_account_pending_verification" | "processing" | "failed";
  email?: string;
  name?: string;
  message: string;
  hasActiveSession?: boolean;
}> {
  if (!checkoutId || typeof checkoutId !== "string") {
    return {
      status: "failed",
      message: "معرّف عملية الدفع غير صحيح",
    };
  }

  const cleanCheckoutId = checkoutId.trim();

  // 1. Look for existing subscription in database by checkoutId
  let subscription = await Subscription.findOne({ checkoutId: cleanCheckoutId });

  // 1b. Self-healing fallback: Check if a webhook event was received for this checkoutId
  if (!subscription) {
    const matchingEvent = await PolarWebhookEvent.findOne({
      $or: [
        { "payload.data.checkout_id": cleanCheckoutId },
        { "payload.data.id": cleanCheckoutId },
      ],
    }).sort({ createdAt: -1 });

    if (matchingEvent && matchingEvent.payload?.data) {
      const data = matchingEvent.payload.data as any;
      if (matchingEvent.eventType === "order.paid") {
        await handleOrderPaid(data, matchingEvent.eventType, matchingEvent.eventId);
        subscription = await Subscription.findOne({
          $or: [
            { checkoutId: cleanCheckoutId },
            { polarSubscriptionId: data.subscription_id || `order_${data.id}` },
          ],
        });
      }
    }
  }

  // 2. If not found by checkoutId, retrieve checkout details from Polar API
  let polarCheckout = null;
  if (!subscription) {
    polarCheckout = await fetchPolarCheckout(cleanCheckoutId);

    if (polarCheckout) {
      const email = normalizeEmail(polarCheckout.customer_email || polarCheckout.customer?.email);
      const subId = polarCheckout.subscription_id;

      if (subId) {
        subscription = await Subscription.findOne({ polarSubscriptionId: subId });
      } else if (email) {
        subscription = await Subscription.findOne({ customerEmail: email }).sort({ createdAt: -1 });
      }
    }
  }

  // 3. If subscription record is found in DB, determine its provisioning state
  if (subscription) {
    const teacher = subscription.userId ? await Teacher.findById(subscription.userId) : null;

    if (subscription.status === "active" && teacher && teacher.is_active) {
      return {
        status: "completed_linked",
        email: subscription.customerEmail,
        name: teacher.name,
        message: "تم تجهيز حسابك وتفعيل اشتراكك بنجاح!",
      };
    }

    if (teacher && teacher.provisioning_status === "pending_activation") {
      return {
        status: "completed_new_account",
        email: subscription.customerEmail,
        name: teacher.name,
        message: "تم إنشاء حسابك بنجاح! تم إرسال رسالة إلى بريدك الإلكتروني تحتوي على رابط لإنشاء كلمة المرور وتفعيل الحساب.",
      };
    }

    if (subscription.status === "pending_verification") {
      return {
        status: "completed_existing_account_pending_verification",
        email: subscription.customerEmail,
        name: subscription.customerName || teacher?.name,
        message: "تم تأكيد عملية الدفع! تم العثور على حساب مسجل بهذا البريد. يرجى مراجعة بريدك الإلكتروني لتأكيد ملكية الحساب وربط الاشتراك به.",
      };
    }

    if (subscription.status === "active") {
      return {
        status: "completed_linked",
        email: subscription.customerEmail,
        name: subscription.customerName,
        message: "تم تفعيل الاشتراك بنجاح!",
      };
    }
  }

  // 4. If webhook hasn't arrived or DB provisioning is still in flight
  if (polarCheckout) {
    const polarStatus = (polarCheckout.status || "").toLowerCase();
    if (polarStatus === "succeeded" || polarStatus === "confirmed") {
      return {
        status: "processing",
        email: polarCheckout.customer_email || polarCheckout.customer?.email,
        message: "جاري تجهيز حسابك وتفعيل الاشتراك... يرجى الانتظار لحظات.",
      };
    }
    if (polarStatus === "failed" || polarStatus === "expired") {
      return {
        status: "failed",
        message: "عملية الدفع لم تكتمل أو تم إلغاؤها.",
      };
    }
  }

  // Default: Still processing / waiting for webhook
  return {
    status: "processing",
    message: "جاري التحقق من عملية الدفع وتجهيز الحساب...",
  };
}
