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


export function getLocationNames(districtValue, upazilaValue, allowNames = false) {
  const district = getDistrict(districtValue)
    ?? (allowNames ? districts.find(({ name }) => name === districtValue) : undefined);
  const upazila = district && getUpazilas(district.id).find(({ id, name }) =>
    id === upazilaValue || (allowNames && name === upazilaValue));
  return { district: district?.name, upazila: upazila?.name };
}
