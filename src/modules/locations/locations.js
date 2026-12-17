import districtData from "../../data/districts.json" with { type: "json" };
import upazilaData from "../../data/upazilas.json" with { type: "json" };

export const districts = Object.freeze(districtData.map(Object.freeze));
const upazilas = upazilaData.map(Object.freeze);

export function getDistrict(districtId) {
  return districts.find(({ id }) => id === districtId);
}

export function getUpazilas(districtId) {
  return upazilas.filter((upazila) => upazila.districtId === districtId);
}

export function isValidLocation(districtId, upazilaId) {
  return upazilas.some(({ id, districtId: parentId }) => id === upazilaId && parentId === districtId);
}
