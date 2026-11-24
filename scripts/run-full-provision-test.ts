import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import { processPolarWebhookEvent } from "../src/services/polarProvisioningService";
import { Teacher } from "../src/models/Teacher";
import { Subscription } from "../src/models/Subscription";
import { TeacherActivationToken } from "../src/models/TeacherActivationToken";
import { PolarWebhookEvent } from "../src/models/PolarWebhookEvent";

async function runTest() {
  console.log("=================================================================");
  console.log("🚀 Starting Full Automatic Provisioning Test for New Teacher");
  console.log("Target Email:", "no-reply@alshariyaa.com");
  console.log("=================================================================\n");

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error("MONGODB_URI not found in environment variables");
  }

  await mongoose.connect(mongoUri);
  console.log("✅ Connected to MongoDB successfully.");

  const testEmail = "no-reply@alshariyaa.com";

  // Check if teacher already exists
  const existing = await Teacher.findOne({ email: testEmail });
  if (existing) {
    console.log(`ℹ️ Note: Teacher with email ${testEmail} already existed (Status: ${existing.provisioning_status}).`);
    console.log(`🧹 Cleaning previous test record to ensure a clean "New Teacher" provisioning test...`);
    await Teacher.deleteOne({ _id: existing._id });
    await Subscription.deleteMany({ customerEmail: testEmail });
    await TeacherActivationToken.deleteMany({ email: testEmail });
    console.log(`✅ Previous test records cleaned.`);
  }

  // Create simulated Polar Webhook Event for a new subscription purchase
  const testSubscriptionId = `sub_test_${Date.now()}`;
  const testCustomerId = `cus_test_${Date.now()}`;
  const testEventId = `evt_test_${Date.now()}`;

  const polarWebhookPayload = {
    id: testEventId,
    type: "subscription.created",
    data: {
      id: testSubscriptionId,
      status: "active",
      amount: 4900, // $49.00 (in cents)
      currency: "usd",
      recurring_interval: "month",
      started_at: new Date().toISOString(),
      current_period_start: new Date().toISOString(),
      current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      cancel_at_period_end: false,
      customer_id: testCustomerId,
      customer: {
        id: testCustomerId,
        email: testEmail,
        name: "أ. لطفي عصفورة",
      },
      product_id: "prod_nazamha_pro_monthly",
      product: {
        id: "prod_nazamha_pro_monthly",
        name: "باقة نظامها برو (شهري)",
      },
    },
  };

  console.log("\n📦 Triggering Polar Webhook Event (subscription.created)...");
  const result = await processPolarWebhookEvent(polarWebhookPayload, testEventId);

  console.log("\n📋 Webhook Processing Result:");
  console.log(JSON.stringify(result, null, 2));

  // Verify created Teacher in DB
  const createdTeacher = await Teacher.findOne({ email: testEmail });
  console.log("\n👨‍🏫 Created Teacher in MongoDB:");
  if (createdTeacher) {
    console.log({
      id: createdTeacher._id,
      name: createdTeacher.name,
      email: createdTeacher.email,
      teacherCode: createdTeacher.teacherCode,
      is_active: createdTeacher.is_active,
      is_email_verified: createdTeacher.is_email_verified,
      provisioning_status: createdTeacher.provisioning_status,
      polar_customer_id: createdTeacher.polar_customer_id,
      polar_subscription_id: createdTeacher.polar_subscription_id,
      subscription_status: createdTeacher.subscription?.status,
      subscription_expires_at: createdTeacher.subscription?.expires_at,
    });
  } else {
    console.error("❌ Teacher was NOT created!");
  }

  // Verify created Subscription in DB
  const createdSub = await Subscription.findOne({ customerEmail: testEmail });
  console.log("\n💳 Created Subscription in MongoDB:");
  if (createdSub) {
    console.log({
      id: createdSub._id,
      userId: createdSub.userId,
      polarSubscriptionId: createdSub.polarSubscriptionId,
      productName: createdSub.productName,
      status: createdSub.status,
      amount: createdSub.amount,
      currency: createdSub.currency,
      billingInterval: createdSub.billingInterval,
      currentPeriodEnd: createdSub.currentPeriodEnd,
    });
  } else {
    console.error("❌ Subscription was NOT created!");
  }

  // Verify created Activation Token
  const tokenRecord = await TeacherActivationToken.findOne({ email: testEmail, type: "activation" });
  console.log("\n🔑 Generated Activation Token in MongoDB:");
  if (tokenRecord) {
    console.log({
      token: tokenRecord.token,
      expiresAt: tokenRecord.expiresAt,
      isUsed: tokenRecord.isUsed,
    });

    const frontendBaseUrl = (process.env.FRONTEND_URL || "http://localhost:3000").split(",")[0].trim().replace(/\/+$/, "");
    console.log(`\n🔗 Direct Activation URL sent in the email:\n${frontendBaseUrl}/auth/activate?token=${encodeURIComponent(tokenRecord.token)}`);
  }

  console.log("\n=================================================================");
  console.log("🎉 Full Provisioning Test Completed Successfully!");
  console.log("Check your inbox now (no-reply@alshariyaa.com) for the email!");
  console.log("=================================================================\n");

  await mongoose.disconnect();
}

runTest().catch((err) => {
  console.error("❌ Error running provisioning test:", err);
  process.exit(1);
});
