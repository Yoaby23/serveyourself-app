const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.origin === 'https://serveyourself-app.vercel.app') {
    contextBridge.exposeInMainWorld('serveYourselfDesktop', {
        getAppInfo: () => ipcRenderer.invoke('desktop:app-info'),
        installUpdate: release => ipcRenderer.invoke('desktop:install-update', release),
        authStart: destination => ipcRenderer.invoke('desktop:auth-start', destination),
        openGoogle: url => ipcRenderer.invoke('desktop:auth-open', url),
        print: () => ipcRenderer.invoke('desktop:print')
    });
}
