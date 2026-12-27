import { createSseHub } from "@t3tools/pac-app-sdk";

// 保持每个浏览器只占一个 SSE 连接。共享权限会动态变化，编辑事件必须在发送时重新判断。
// 个人事件只让收件人重新拉取，不在事件正文中传送文档和通知数据。
export class DocEvents {
  constructor(canRead) {
    this.canRead = canRead;
    this.channels = new Map();
  }

  handle(req, res, visitor) {
    const uid = visitor?.kind === "user" && visitor.id ? visitor.id : null;
    const hub = this.channels.get(uid) ?? createSseHub();
    this.channels.set(uid, hub);
    hub.handle(req, res);
    req.on("close", () => {
      if (hub.size) return;
      hub.close();
      this.channels.delete(uid);
    });
  }

  publish(topic, event, data) {
    for (const [uid, hub] of this.channels) {
      if (topic === "public" || (uid && this.canRead(data.docId, uid))) hub.publish(topic, event, data);
    }
  }

  refresh(uid, event) {
    if (uid) this.channels.get(uid)?.publish("*", event, {});
  }
}
