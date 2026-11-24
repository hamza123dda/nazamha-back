import { Router } from "express";
import {
  handleWebhook,
  getCheckoutStatus,
  activateAccount,
  linkAccount,
  linkCurrentUser,
  getAdminSubscriptions,
} from "../controllers/polarController";
import { protect, superAdminOnly } from "../middleware/auth";
import { asyncHandler } from "../middleware/asyncHandler";

const router = Router();

// Webhook endpoint (Raw body handling configured in app.ts)
router.post("/webhook", asyncHandler(handleWebhook));

// Public Checkout Status & Account Provisioning Actions
router.get("/checkout-status", asyncHandler(getCheckoutStatus));
router.post("/activate", asyncHandler(activateAccount));
router.post("/link", asyncHandler(linkAccount));

// Authenticated Teacher linking action
router.post("/link-current-user", protect, asyncHandler(linkCurrentUser));

// Super Admin Polar Subscription Management
router.get("/admin/subscriptions", protect, superAdminOnly, asyncHandler(getAdminSubscriptions));

export default router;
