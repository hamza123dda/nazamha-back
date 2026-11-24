import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { getCheckoutProvisioningStatus } from "../src/services/polarProvisioningService";

async function testFix() {
  await mongoose.connect(process.env.MONGODB_URI!);
  console.log("Connected to MongoDB.");

  const checkoutId = "0105f0cc-8c18-419c-9b18-5dfd161cd09b";
  console.log("Testing getCheckoutProvisioningStatus for:", checkoutId);

  const statusResult = await getCheckoutProvisioningStatus(checkoutId);
  console.log("\nResult from getCheckoutProvisioningStatus:");
  console.log(JSON.stringify(statusResult, null, 2));

  await mongoose.disconnect();
}

testFix().catch(console.error);
