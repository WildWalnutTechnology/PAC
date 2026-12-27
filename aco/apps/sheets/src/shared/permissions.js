// 网关的访问者类型和 ID 一起标识账号。只有没有 ID 的历史数据才需要用名字匹配。
export function isCreator(doc, visitor) {
  const owner = doc.createdBy;
  if (!owner || !visitor) return false;
  if (owner.id) return owner.kind === visitor.kind && owner.id === visitor.id;
  return (!owner.kind || owner.kind === visitor.kind) && !!owner.label && owner.label === visitor.label;
}

// 老表只有 copy 一个开关，未单独设置 export 时继续沿用原有范围。
export function permissionScope(doc, action) {
  return doc.settings?.[action] ?? doc.settings?.copy ?? "everyone";
}

export function allows(doc, visitor, action) {
  return permissionScope(doc, action) === "everyone" || isCreator(doc, visitor);
}
