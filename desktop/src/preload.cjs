const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("contextLens", {
  progress: () => ipcRenderer.invoke("lens:progress"),
  settings: () => ipcRenderer.invoke("lens:settings"),
  saveSettings: input => ipcRenderer.invoke("lens:save-settings", input),
  notice: input => ipcRenderer.invoke("lens:notice", input),
  autoNotices: command => ipcRenderer.invoke("lens:auto-notices", command),
  campusStatus: () => ipcRenderer.invoke("lens:campus-status"),
  refreshCampus: task => ipcRenderer.invoke("lens:refresh-campus", task),
  guideCoverage: task => ipcRenderer.invoke("lens:guide-coverage", task),
  sample: mode => ipcRenderer.invoke("lens:sample", mode),
  cancel: () => ipcRenderer.invoke("lens:cancel"),
  history: () => ipcRenderer.invoke("lens:history"),
  remove: id => ipcRenderer.invoke("lens:remove", id),
  open: (url, page) => ipcRenderer.invoke("lens:open", url, page),
  pdf: (url, page) => ipcRenderer.invoke("lens:pdf", url, page),
});
