import mongoose from "mongoose";
import { Subscription } from "./Subscription";

// Kept outside the billing collection: demos can never provision paid access.
export const AdminDemoSubscription = mongoose.model("AdminDemoSubscription", Subscription.schema.clone(), "admin_demo_subscriptions");
