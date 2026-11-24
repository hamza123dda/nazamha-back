import mongoose, { Schema, Document, Types } from "mongoose";

export type SubscriptionLifecycleStatus =
  | "active"
  | "trialing"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "revoked"
  | "unpaid"
  | "refunded"
  | "disputed"
  | "pending_verification";

export type BillingInterval = "month" | "year" | "one_time";

export interface ISubscription extends Document {
  userId?: Types.ObjectId | null;
  polarCustomerId: string;
  polarSubscriptionId: string;
  polarProductId: string;
  productName?: string;
  customerEmail: string;
  customerName?: string;
  status: SubscriptionLifecycleStatus;
  billingInterval: BillingInterval;
  currency: string;
  amount: number;
  startedAt?: Date | null;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date | null;
  checkoutId?: string | null;
  lastWebhookEvent?: string | null;
  lastWebhookAt?: Date | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const SubscriptionSchema = new Schema<ISubscription>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "Teacher",
      default: null,
      index: true,
    },
    polarCustomerId: {
      type: String,
      required: [true, "Polar Customer ID is required"],
      trim: true,
      index: true,
    },
    polarSubscriptionId: {
      type: String,
      required: [true, "Polar Subscription ID is required"],
      unique: true,
      trim: true,
    },
    polarProductId: {
      type: String,
      required: [true, "Polar Product ID is required"],
      trim: true,
      index: true,
    },
    productName: {
      type: String,
      trim: true,
      default: "اشتراك نظامها",
    },
    customerEmail: {
      type: String,
      required: [true, "Customer email is required"],
      lowercase: true,
      trim: true,
      index: true,
    },
    customerName: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: [
        "active",
        "trialing",
        "past_due",
        "canceled",
        "incomplete",
        "revoked",
        "unpaid",
        "refunded",
        "disputed",
        "pending_verification",
      ],
      default: "active",
      index: true,
    },
    billingInterval: {
      type: String,
      enum: ["month", "year", "one_time"],
      default: "month",
    },
    currency: {
      type: String,
      default: "usd",
      uppercase: true,
      trim: true,
    },
    amount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    currentPeriodStart: {
      type: Date,
      default: null,
    },
    currentPeriodEnd: {
      type: Date,
      default: null,
    },
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false,
    },
    canceledAt: {
      type: Date,
      default: null,
    },
    checkoutId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    lastWebhookEvent: {
      type: String,
      default: null,
    },
    lastWebhookAt: {
      type: Date,
      default: null,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        delete ret.__v;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

SubscriptionSchema.index({ userId: 1, status: 1 });
SubscriptionSchema.index({ customerEmail: 1, status: 1 });
SubscriptionSchema.index({ currentPeriodEnd: 1 });
SubscriptionSchema.index({ createdAt: -1 });

export const Subscription = mongoose.model<ISubscription>(
  "Subscription",
  SubscriptionSchema
);
