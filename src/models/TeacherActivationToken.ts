import mongoose, { Schema, Document, Types } from "mongoose";

export type ActivationTokenType = "new_account_activation" | "link_subscription";

export interface ITeacherActivationToken extends Document {
  token: string;
  teacherId: Types.ObjectId;
  subscriptionId?: Types.ObjectId | null;
  polarSubscriptionId?: string | null;
  email: string;
  type: ActivationTokenType;
  expiresAt: Date;
  isUsed: boolean;
  usedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const TeacherActivationTokenSchema = new Schema<ITeacherActivationToken>(
  {
    token: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    teacherId: {
      type: Schema.Types.ObjectId,
      ref: "Teacher",
      required: true,
      index: true,
    },
    subscriptionId: {
      type: Schema.Types.ObjectId,
      ref: "Subscription",
      default: null,
      index: true,
    },
    polarSubscriptionId: {
      type: String,
      default: null,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["new_account_activation", "link_subscription"],
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    isUsed: {
      type: Boolean,
      default: false,
      index: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

TeacherActivationTokenSchema.index({ token: 1 }, { unique: true });
TeacherActivationTokenSchema.index({ email: 1, type: 1, isUsed: 1 });
TeacherActivationTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const TeacherActivationToken = mongoose.model<ITeacherActivationToken>(
  "TeacherActivationToken",
  TeacherActivationTokenSchema
);
