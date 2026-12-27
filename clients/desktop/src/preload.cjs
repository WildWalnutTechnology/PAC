const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pac", {
  mac: process.platform === "darwin",
  list: () => ipcRenderer.invoke("servers:list"),
  open: (id, name, link) => ipcRenderer.invoke("servers:open", { id, name, link }),
  remove: (id) => ipcRenderer.invoke("servers:remove", { id }),
  back: () => ipcRenderer.invoke("servers:back"),
});
