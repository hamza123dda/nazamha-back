import { Subscription } from "../models/Subscription";
import { AdminDemoSubscription } from "../models/AdminDemoSubscription";
import { Teacher } from "../models/Teacher";
import { adminSubscriptionFilters, escapeLiteralSearch } from "../utils/adminSubscriptionFilters";

export async function listAdminSubscriptions(raw: Record<string, unknown>) {
  const filters = adminSubscriptionFilters(raw);
  const query: Record<string, any> = {};
  if (filters.status !== "all") query.status = filters.status;
  if (Object.keys(filters.createdAt).length) query.createdAt = filters.createdAt;
  if (filters.search) {
    const expression = { $regex: escapeLiteralSearch(filters.search), $options: "i" };
    const teachers = await Teacher.find({ $or: [{ name: expression }, { email: expression }, { teacherCode: expression }] }).select("_id").lean();
    query.$or = ["customerEmail", "customerName", "polarCustomerId", "polarSubscriptionId", "productName"].map(field => ({ [field]: expression }));
    if (teachers.length) query.$or.push({ userId: { $in: teachers.map(teacher => teacher._id) } });
  }
  const primary = filters.source === "demo" ? AdminDemoSubscription : Subscription;
  const base: any[] = [{ $match: query }, { $addFields: { isDemo: filters.source === "demo" } }];
  if (filters.source === "all") base.push({ $unionWith: { coll: AdminDemoSubscription.collection.name, pipeline: [{ $match: query }, { $addFields: { isDemo: true } }] } });
  const [metadata] = await primary.aggregate([...base, { $facet: {
    total: [{ $count: "count" }],
    stats: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
    amounts: [{ $match: { status: "active" } }, { $group: { _id: { currency: "$currency", interval: "$billingInterval", isDemo: "$isDemo" }, count: { $sum: 1 }, totalAmount: { $sum: "$amount" } } }],
    sources: [{ $group: { _id: "$isDemo", count: { $sum: 1 } } }],
  } }]);
  const total = metadata?.total[0]?.count || 0;
  const pages = Math.max(1, Math.ceil(total / filters.limit));
  const page = Math.min(filters.page, pages);
  const subscriptions = await primary.aggregate([...base,
    { $sort: { createdAt: -1, _id: -1 } }, { $skip: (page - 1) * filters.limit }, { $limit: filters.limit },
    { $lookup: { from: Teacher.collection.name, let: { teacherId: "$userId" }, pipeline: [
      { $match: { $expr: { $eq: ["$_id", "$$teacherId"] }, deleted_at: null } },
      { $project: { name: 1, email: 1, teacherCode: 1, is_active: 1, provisioning_status: 1, is_email_verified: 1, created_at: 1 } },
    ], as: "teacher" } },
    { $set: { userId: { $ifNull: [{ $arrayElemAt: ["$teacher", 0] }, null] } } }, { $unset: "teacher" },
  ]);
  return { subscriptions, total, page, pages,
    stats: Object.fromEntries((metadata?.stats || []).map((item: any) => [item._id, { count: item.count }])),
    amounts: (metadata?.amounts || []).map((item: any) => ({ currency: item._id.currency, billingInterval: item._id.interval, isDemo: item._id.isDemo, count: item.count, totalAmount: item.totalAmount })),
    sources: { real: metadata?.sources.find((item: any) => item._id === false)?.count || 0, demo: metadata?.sources.find((item: any) => item._id === true)?.count || 0 },
  };
}
