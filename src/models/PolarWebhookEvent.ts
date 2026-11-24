import mongoose, { Schema, Document } from "mongoose";

export interface IPolarWebhookEvent extends Document {
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: "processed" | "failed" | "ignored";
  error?: string | null;
  processedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const PolarWebhookEventSchema = new Schema<IPolarWebhookEvent>(
  {
    eventId: {
      type: String,
      required: [true, "Event ID is required"],
      unique: true,
      trim: true,
      index: true,
    },
    eventType: {
      type: String,
      required: [true, "Event type is required"],
      trim: true,
      index: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      enum: ["processed", "failed", "ignored"],
      default: "processed",
      index: true,
    },
    error: {
      type: String,
      default: null,
    },
    processedAt: {
      type: Date,
      default: Date.now,
      index: true,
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
  }
);

PolarWebhookEventSchema.index({ eventId: 1 }, { unique: true });
PolarWebhookEventSchema.index({ eventType: 1, processedAt: -1 });

export const PolarWebhookEvent = mongoose.model<IPolarWebhookEvent>(
  "PolarWebhookEvent",
  PolarWebhookEventSchema
);
