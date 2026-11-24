import { Resend } from "resend";
import dotenv from "dotenv";
dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);

async function test() {
  console.log("RESEND_API_KEY starts with:", process.env.RESEND_API_KEY?.substring(0, 10));

  console.log("\n1. Testing with alshariyaa.com...");
  const res1 = await resend.emails.send({
    from: "منصة نظامها <no-reply@alshariyaa.com>",
    to: ["no-reply@alshariyaa.com"],
    subject: "اختبار تجريبي لنظامها",
    text: "مرحبا بك في نظامها",
  });
  console.log("Result 1 (alshariyaa.com):", JSON.stringify(res1, null, 2));

  if (res1.error) {
    console.log("\n2. Testing with fallback...");
    const res2 = await resend.emails.send({
      from: "منصة نظامها <no-reply@alshariyaa.com>",
      to: ["no-reply@alshariyaa.com"],
      subject: "اختبار تجريبي لنظامها (fallback)",
      text: "مرحبا بك في نظامها",
    });
    console.log("Result 2 (fallback):", JSON.stringify(res2, null, 2));
  }
}

test().catch(console.error);
