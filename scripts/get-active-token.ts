import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { TeacherActivationToken } from "../src/models/TeacherActivationToken";
import { Teacher } from "../src/models/Teacher";
import { Subscription } from "../src/models/Subscription";

async function check() {
  await mongoose.connect(process.env.MONGODB_URI!);
  const teacher = await Teacher.findOne({ email: "no-reply@alshariyaa.com" });
  const tokenRecord = await TeacherActivationToken.findOne({ email: "no-reply@alshariyaa.com", isUsed: false }).sort({ createdAt: -1 });
  const sub = await Subscription.findOne({ customerEmail: "no-reply@alshariyaa.com" });

  console.log("-----------------------------------------");
  console.log("👨‍🏫 Teacher:", teacher ? {
    id: teacher._id,
    name: teacher.name,
    email: teacher.email,
    teacherCode: teacher.teacherCode,
    is_active: teacher.is_active,
    is_email_verified: teacher.is_email_verified,
    provisioning_status: teacher.provisioning_status,
  } : "NOT FOUND");

  console.log("💳 Subscription:", sub ? {
    status: sub.status,
    productName: sub.productName,
    billingInterval: sub.billingInterval,
    amount: sub.amount,
  } : "NOT FOUND");

  console.log("🔑 Token Record:", tokenRecord ? {
    token: tokenRecord.token,
    type: tokenRecord.type,
    expiresAt: tokenRecord.expiresAt,
    isUsed: tokenRecord.isUsed,
  } : "NOT FOUND");

  if (tokenRecord) {
    console.log("\n🌐 Local Activation URL (إذا كان السيرفر المحلي يعمل):");
    console.log(`http://localhost:3000/auth/activate?token=${encodeURIComponent(tokenRecord.token)}`);

    console.log("\n🌐 Production Activation URL (كما أُرسل في الإيميل):");
    console.log(`https://www.alshariyaa.com/auth/activate?token=${encodeURIComponent(tokenRecord.token)}`);
  }
  console.log("-----------------------------------------");

  await mongoose.disconnect();
}

check().catch(console.error);
