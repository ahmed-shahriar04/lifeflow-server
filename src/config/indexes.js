export const collections = Object.freeze({
  donationRequests: "donationRequests",
  fundings: "fundings",
});

export async function initializeIndexes(database) {
  await database.collection("user").createIndex({
    bloodGroup: 1, district: 1, upazila: 1, name: 1, _id: 1,
  }, {
    name: "public_donor_search",
    partialFilterExpression: { role: "donor", status: "active", donorSearchVisible: true },
    timeoutMS: 15_000,
  });

  await database.collection(collections.donationRequests).createIndexes([
    { name: "requester_created", key: { requesterId: 1, createdAt: -1 } },
    { name: "status_created", key: { status: 1, createdAt: -1 } },
    { name: "created", key: { createdAt: -1 } },
  ], { timeoutMS: 15_000 });

  await database.collection(collections.fundings).createIndexes([
    { name: "created", key: { createdAt: -1 } },
    { name: "verified_history", key: { paymentProvider: 1, paymentStatus: 1, paidAt: -1, _id: -1 } },
    {
      name: "checkout_attempt",
      key: { userId: 1, checkoutKey: 1 },
      unique: true,
      partialFilterExpression: { checkoutKey: { $type: "string", $gt: "" } },
    },
    {
      name: "provider_reference",
      key: { paymentProvider: 1, paymentReference: 1 },
      unique: true,
      partialFilterExpression: {
        paymentProvider: { $type: "string", $gt: "" },
        paymentReference: { $type: "string", $gt: "" },
      },
    },
  ], { timeoutMS: 15_000 });
}
