// Preload for every app page. The rail, launcher and dialog APIs go only to our
// own local pages (file:). Cockpit itself, served over http(s), gets a
// cosmetic call (its theme setting) and one that lets a chat session use another
// machine (allowMachine), and nothing that touches files, processes or the server: a page a user previews could reach whatever is
// exposed here. The main process re-checks the sender on every call, so this
// is the first fence, not the only one.
const { contextBridge, ipcRenderer } = require('electron');

// What a cockpit page may tell the app. Its theme setting
// ('system' | 'light' | 'dark'), so the native title bar matches. Top frame
// only (preloads do not run in subframes); main validates origin and value.
if (/^https?:$/.test(location.protocol) && window.self === window.top) {
  contextBridge.exposeInMainWorld('cockpitDesktop', {
    setTheme: (theme) => ipcRenderer.send('desktop:theme', theme),
    // 'en' | 'zh', for the rail, the menu and the dialogs of the app.
    setLanguage: (language) => ipcRenderer.send('desktop:language', language),
    // The user let a session use another machine. The page names both; the credential
    // goes from one server to the other and never through here.
    allowMachine: (requestId, machineId) => ipcRenderer.invoke('desktop:allow-machine', requestId, machineId),
  });
}

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('cockpitLauncher', {
    getState: () => ipcRenderer.invoke('launcher:get-state'),
    getStrings: () => ipcRenderer.invoke('launcher:strings'),
    action: (name) => ipcRenderer.invoke('launcher:action', name),
    onState: (callback) => {
      ipcRenderer.on('launcher:state', (_event, state) => callback(state));
    },
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/rail.html')) {
  contextBridge.exposeInMainWorld('cockpitRail', {
    ready: () => ipcRenderer.send('rail:ready'),
    onState: (callback) => {
      ipcRenderer.on('rail:state', (_event, state) => callback(state));
    },
    select: (id) => ipcRenderer.send('rail:select', id),
    action: (id, action) => ipcRenderer.send('rail:action', id, action),
    add: () => ipcRenderer.send('rail:add'),
    addLocal: () => ipcRenderer.send('rail:add-local'),
    place: (id, target, after) => ipcRenderer.send('rail:place', id, target, after),
    fold: (folded) => ipcRenderer.send('rail:fold', folded),
    edge: () => ipcRenderer.send('rail:edge'),
    hold: (held) => ipcRenderer.send('rail:hold', held),
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/dialog.html')) {
  contextBridge.exposeInMainWorld('cockpitDialog', {
    context: () => ipcRenderer.invoke('dialog:context'),
    submit: (values) => ipcRenderer.invoke('dialog:submit', values),
    dirty: (dirty) => ipcRenderer.invoke('dialog:dirty', dirty),
    cancel: () => ipcRenderer.invoke('dialog:cancel'),
    addLocal: () => ipcRenderer.invoke('dialog:add-local'),
    height: (height) => ipcRenderer.invoke('dialog:height', height),
  });
}
