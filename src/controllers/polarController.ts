import { Request, Response } from "express";
import { AuthRequest } from "../middleware/auth";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { validatePolarWebhook, PolarWebhookHeaders } from "../services/polarClient";
import {
  processPolarWebhookEvent,
  activateNewTeacherAccount,
  linkSubscriptionToAccount,
  linkSubscriptionForCurrentUser,
  getCheckoutProvisioningStatus,
} from "../services/polarProvisioningService";
import { Subscription } from "../models/Subscription";
import { Teacher } from "../models/Teacher";
import jwt from "jsonwebtoken";

const IS_PROD = process.env.NODE_ENV === "production";

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: IS_PROD,
  sameSite: (IS_PROD ? "none" : "strict") as "none" | "strict",
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  path: "/",
};

const signTeacherToken = (id: string, extra: Record<string, unknown> = {}): string => {
  const expiresIn = (process.env.JWT_EXPIRES_IN || "7d") as `${number}${'s'|'m'|'h'|'d'|'w'|'y'}` | number;
  return jwt.sign({ id, user_type: "teacher", ...extra }, process.env.JWT_SECRET!, { expiresIn });
};

/**
 * POST /api/polar/webhook
 * Receives and validates raw webhooks from Polar
 */
export async function handleWebhook(req: Request, res: Response): Promise<void> {
  const rawBody = req.body;
  if (!rawBody || (typeof rawBody !== "string" && !Buffer.isBuffer(rawBody) && Object.keys(rawBody).length === 0)) {
    res.status(400).json({ message: "Raw webhook body is missing" });
    return;
  }

  const headers: PolarWebhookHeaders = {
    "webhook-id": (req.headers["webhook-id"] as string) || (req.headers["Webhook-Id"] as string) || "",
    "webhook-timestamp": (req.headers["webhook-timestamp"] as string) || (req.headers["Webhook-Timestamp"] as string) || "",
    "webhook-signature": (req.headers["webhook-signature"] as string) || (req.headers["Webhook-Signature"] as string) || "",
  };

  let event: any;
  try {
    event = await validatePolarWebhook(rawBody, headers);
  } catch (error: any) {
    if (error instanceof webhooks.PolarWebhookVerificationError) {
      console.warn(`[PolarWebhook] Verification failed: ${error.message}`);
      res.status(403).json({ message: "Invalid webhook signature" });
      return;
    }
    console.error("[PolarWebhook] Webhook validation error:", error);
    res.status(400).json({ message: error.message || "Failed to validate webhook" });
    return;
  }

  const rawEventId = headers["webhook-id"];

  try {
    const result = await processPolarWebhookEvent(event, rawEventId);
    res.status(202).json(result);
  } catch (error: any) {
    console.error(`[PolarWebhook] Error processing event ${event?.type}:`, error);
    res.status(500).json({ message: "Internal error processing webhook" });
  }
}

/**
 * GET /api/polar/checkout-status?checkout_id=...
 * Safe polling endpoint for Success URL page
 */
export async function getCheckoutStatus(req: Request, res: Response): Promise<void> {
  const checkoutId = (req.query.checkout_id || req.query.checkoutId) as string;

  if (!checkoutId) {
    res.status(400).json({ message: "checkout_id مطلوب" });
    return;
  }

  try {
    const statusResult = await getCheckoutProvisioningStatus(checkoutId);
    res.json(statusResult);
  } catch (error: any) {
    console.error("[PolarController] getCheckoutStatus error:", error);
    res.status(500).json({ status: "failed", message: error.message || "فشل جلب حالة العملية" });
  }
}

/**
 * POST /api/polar/activate
 * Public activation endpoint for new teacher accounts
 */
export async function activateAccount(req: Request, res: Response): Promise<void> {
  const { token, password } = req.body;

  if (!token || !password) {
    res.status(400).json({ message: "رمز التفعيل وكلمة المرور مطلوبان" });
    return;
  }

  try {
    const { teacher, message } = await activateNewTeacherAccount({ token, password });

    // Issue auth token and set cookie so the user is instantly logged in
    const jwtToken = signTeacherToken(teacher.id.toString());
    res.cookie("token", jwtToken, COOKIE_OPTIONS);

    res.json({
      success: true,
      message,
      token: jwtToken,
      teacher,
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message || "فشل تفعيل الحساب" });
  }
}

/**
 * POST /api/polar/link
 * Public verification endpoint to link subscription to an existing account via email token
 */
export async function linkAccount(req: Request, res: Response): Promise<void> {
  const { token } = req.body;

  if (!token) {
    res.status(400).json({ message: "رمز التأكيد مطلوب" });
    return;
  }

  try {
    const { teacher, message } = await linkSubscriptionToAccount({ token });

    res.json({
      success: true,
      message,
      teacher,
    });
  } catch (error: any) {
    res.status(400).json({ message: error.message || "فشل تأكيد ربط الاشتراك" });
  }
}

/**
 * POST /api/polar/link-current-user
 * Protected endpoint for an authenticated teacher to immediately link a pending subscription
 */
export async function linkCurrentUser(req: AuthRequest, res: Response): Promise<void> {
  const { subscriptionId } = req.body;

  if (!subscriptionId) {
    res.status(400).json({ message: "معرف الاشتراك مطلوب" });
    return;
  }

  try {
    const result = await linkSubscriptionForCurrentUser({
      teacherId: req.user!.id,
      subscriptionId,
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ message: error.message || "تعذر ربط الاشتراك" });
  }
}

/**
 * GET /api/polar/admin/subscriptions
 * Super Admin endpoint to list all Polar subscriptions & associated teachers
 */
export async function getAdminSubscriptions(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { listAdminSubscriptions } = await import("../services/adminSubscriptionListing");
    res.json(await listAdminSubscriptions(req.query));
  } catch (error) {
    if (error instanceof Error && /غير صالح|يجب ألا/.test(error.message)) { res.status(400).json({ message: error.message }); return; }
    throw error;
  }
}
