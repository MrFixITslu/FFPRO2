export function isLegacyIdentity(user) {
  return Boolean(user && user.hub_organization_id == null && user.hub_user_id == null);
}
export function sameIdentityScope(owner, member) {
  if (!owner || !member) return false;
  if (isLegacyIdentity(owner)) return isLegacyIdentity(member);
  return typeof owner.hub_organization_id === 'string' && owner.hub_organization_id.length > 0 &&
    Boolean(owner.hub_user_id) && Boolean(member.hub_user_id) &&
    owner.hub_organization_id === member.hub_organization_id;
}
