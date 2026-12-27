import "./guest.css";

/** 组织外的访客（公开链接）。服务端写在首屏 HTML 里，第一帧就能收起用不上的入口；权限仍由服务端校验。 */
export const GUEST = typeof document !== "undefined" && !!document.querySelector('meta[name="pac-docs-guest"]');
if (GUEST) document.documentElement.setAttribute("data-docs-guest", "");
