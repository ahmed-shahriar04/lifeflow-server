import { matchesRedCellGroup } from "./red-cell-compatibility.js";
import { getLocationNames } from "../locations/locations.js";

export const publicFields = {
  recipientName: 1, recipientDistrict: 1, recipientUpazila: 1, district: 1, upazila: 1, bloodGroup: 1,
  donationDate: 1, donationTime: 1, status: 1, demo: 1,
};

export const privateFields = {
  ...publicFields, requesterId: 1, donorId: 1, hospitalName: 1, fullAddress: 1,
  requestMessage: 1, createdAt: 1, updatedAt: 1,
};

export function presentPublic(row) {
  const { _id, recipientName, recipientDistrict, recipientUpazila, bloodGroup, donationDate, donationTime, status, demo } = row;
  const location = demo === true
    ? getLocationNames(recipientDistrict ?? row.district, recipientUpazila ?? row.upazila, true)
    : getLocationNames(recipientDistrict, recipientUpazila);
  return {
    id: _id.toHexString(), recipientName, bloodGroup,
    donationDate: donationDate instanceof Date ? donationDate.toISOString().slice(0, 10) : donationDate,
    donationTime, status, ...(demo === true ? { demo: true } : {}),
    district: location.district ?? "",
    upazila: location.upazila ?? "",
  };
}

export function isOwner(row, user) {
  return row.requesterId?.equals(user._id) ?? false;
}

export function permissions(row, user) {
  if (!row.requesterId || !(row.updatedAt instanceof Date)) {
    return { edit: false, remove: false, confirm: false, changeStatus: false };
  }
  const owner = isOwner(row, user);
  const manage = user.role === "admin" || user.role === "volunteer";
  const edit = user.role === "admin" || (user.role === "donor" && owner);
  return {
    edit,
    remove: edit,
    confirm: user.role === "donor" && row.status === "pending" && !row.donorId && !owner && (row.demo === true) === (user.demo === true)
      && matchesRedCellGroup(user.bloodGroup, row.bloodGroup),
    changeStatus: row.status === "inprogress" && (manage || owner),
  };
}

export async function loadPeople(db, ids) {
  const unique = [...new Map(ids.filter(Boolean).map((id) => [id.toHexString(), id])).values()];
  if (!unique.length) return new Map();
  const records = await db.collection("user").find({ _id: { $in: unique } }, {
    projection: { name: 1, email: 1 }, timeoutMS: 2000,
  }).toArray();
  return new Map(records.map(({ _id, name, email }) => [_id.toHexString(), { name, email }]));
}

export function presentManaged(row, user, people) {
  return {
    ...presentPublic(row),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt ?? null,
    donor: ["inprogress", "done"].includes(row.status) ? people.get(row.donorId?.toHexString()) ?? null : null,
    requester: people.get(row.requesterId?.toHexString()) ?? null,
    hospitalName: row.hospitalName,
    actions: permissions(row, user),
  };
}

export function presentDetails(row, user, people) {
  return {
    ...presentManaged(row, user, people),
    requester: people.get(row.requesterId?.toHexString()) ?? null,
    recipientDistrict: row.recipientDistrict,
    recipientUpazila: row.recipientUpazila,
    hospitalName: row.hospitalName,
    fullAddress: row.fullAddress,
    requestMessage: row.requestMessage,
  };
}
