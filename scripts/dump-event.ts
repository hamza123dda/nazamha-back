import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { PolarWebhookEvent } from "../src/models/PolarWebhookEvent";

async function dumpEvent() {
  await mongoose.connect(process.env.MONGODB_URI!);
  const evt = await PolarWebhookEvent.findOne({ eventId: "23cc8a99-39ef-4c3d-ad2e-d7211d7a54e7" });
  console.log("Full Payload:");
  console.log(JSON.stringify(evt?.payload, null, 2));
  await mongoose.disconnect();
}
dumpEvent().catch(console.error);
