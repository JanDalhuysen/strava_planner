function validCityKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
}

function validCoordinate(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function validNodeId(value) {
  return (typeof value === "string" && /^(?:\d+|virtual_-?\d+\.\d+_-?\d+\.\d+)$/.test(value)) || (Number.isSafeInteger(value) && value >= 0);
}

function validNode(node) {
  if (!node || !validNodeId(node.id)) return false;
  if (!node.isVirtual) return true;
  return (
    typeof node.id === "string" &&
    node.id.startsWith("virtual_") &&
    validCoordinate(node.lat, node.lon) &&
    validNodeId(node.u) &&
    validNodeId(node.v) &&
    Number.isFinite(node.fraction) &&
    node.fraction >= 0 &&
    node.fraction <= 1
  );
}

function validLegs(legs, requirePath = false) {
  return (
    Array.isArray(legs) &&
    legs.length > 0 &&
    legs.every(
      (leg) =>
        leg &&
        Array.isArray(leg.coords) &&
        leg.coords.length > 0 &&
        leg.coords.every((point) => Array.isArray(point) && point.length === 2 && validCoordinate(...point)) &&
        (!requirePath || (Array.isArray(leg.path) && leg.path.length > 0 && leg.path.every(validNodeId))) &&
        (leg.name === undefined || typeof leg.name === "string"),
    )
  );
}

module.exports = { validCityKey, validCoordinate, validNodeId, validNode, validLegs };
