import "dotenv/config";
import mongoose from "mongoose";
import { AdminDemoSubscription } from "../src/models/AdminDemoSubscription";
import { Teacher } from "../src/models/Teacher";

async function main() {
  await mongoose.connect(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 12000 });
  const descriptors = [
    ["ahmed", "active", 250, "EGP", "year"], ["sara", "active", 350, "EGP", "year"],
    ["mohamed", "trialing", 0, "USD", "month"], ["youssef", "past_due", 220, "EGP", "month"],
    ["nour", "pending_verification", 150, "EGP", "year"], ["mariam", "canceled", 200, "EGP", "month"],
    ["nour", "incomplete", 0, "USD", "month"], ["mariam", "unpaid", 200, "EGP", "month"],
    ["youssef", "revoked", 220, "EGP", "month"], ["ahmed", "refunded", 10, "USD", "one_time"],
    ["sara", "disputed", 12, "EUR", "month"], ["ahmed", "active", 8, "USD", "month"],
  ] as const;
  const records = [];
  for (let index = 0; index < descriptors.length; index++) {
    const [slug, status, amount, currency, billingInterval] = descriptors[index];
    const reference = `DEMO-SUB-${String(index + 1).padStart(3, "0")}`;
    const existing = await AdminDemoSubscription.findOne({ polarSubscriptionId: reference });
    if (existing) { records.push({ reference, created: false }); continue; }
    const teacher = await Teacher.findOne({ email: `demo.${slug}@example.test` }).select("name email").lean();
    const createdAt = new Date(Date.now() - index * 86400000);
    await AdminDemoSubscription.create({
      userId: teacher?._id || null, polarSubscriptionId: reference, polarCustomerId: `DEMO-CUSTOMER-${slug}`,
      polarProductId: `DEMO-PRODUCT-${billingInterval}`, productName: `${billingInterval === "year" ? "باقة سنوية" : billingInterval === "month" ? "باقة شهرية" : "اشتراك مرة واحدة"} - تجريبي`,
      customerEmail: `demo.${slug}@example.test`, customerName: teacher?.name || `حساب ${slug} تجريبي`,
      status, amount, currency, billingInterval, createdAt, updatedAt: createdAt,
      startedAt: createdAt, currentPeriodStart: createdAt,
      currentPeriodEnd: new Date(createdAt.getTime() + (status === "revoked" ? 2 : billingInterval === "year" ? 365 : 30) * 86400000),
      cancelAtPeriodEnd: status === "canceled", canceledAt: status === "canceled" ? createdAt : null,
      metadata: { is_demo: true, purpose: "admin-preview", seed_version: 1 },
    });
    records.push({ reference, created: true });
  }
  console.log(JSON.stringify({ collection: AdminDemoSubscription.collection.name, demoSubscriptions: records.length, created: records.filter(record => record.created).length, retained: true, billingProviderCalled: false }));
}
main().catch(error => { console.error(error.name, error.code || "", "تعذر تجهيز الاشتراكات التجريبية"); process.exitCode = 1; }).finally(() => mongoose.disconnect());
