import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { Subscription } from "../src/models/Subscription";
import { PolarWebhookEvent } from "../src/models/PolarWebhookEvent";
import { Teacher } from "../src/models/Teacher";

async function inspect() {
  await mongoose.connect(process.env.MONGODB_URI!);
  console.log("Connected to MongoDB.");

  const checkoutId = "010570cc-8c18-419c-9b18-5dfd161cd09b";
  console.log("Checking checkoutId:", checkoutId);

  const subByCheckout = await Subscription.findOne({ checkoutId });
  console.log("Sub by checkoutId:", subByCheckout);

  const recentEvents = await PolarWebhookEvent.find().sort({ createdAt: -1 }).limit(5);
  console.log("\nRecent PolarWebhookEvents (Last 5):");
  recentEvents.forEach(e => {
    console.log(`- Event ID: ${e.eventId} | Type: ${e.eventType} | Status: ${e.status} | Time: ${e.createdAt}`);
  });

  const recentSubs = await Subscription.find().sort({ createdAt: -1 }).limit(5);
  console.log("\nRecent Subscriptions (Last 5):");
  recentSubs.forEach(s => {
    console.log(`- Sub ID: ${s._id} | Email: ${s.customerEmail} | Status: ${s.status} | CheckoutId: ${s.checkoutId} | Time: ${s.createdAt}`);
  });

  const recentTeachers = await Teacher.find().sort({ createdAt: -1 }).limit(5);
  console.log("\nRecent Teachers (Last 5):");
  recentTeachers.forEach(t => {
    console.log(`- Teacher: ${t.name} | Email: ${t.email} | Active: ${t.is_active} | ProvStatus: ${t.provisioning_status} | Time: ${t.createdAt}`);
  });

  await mongoose.disconnect();
}

inspect().catch(console.error);
