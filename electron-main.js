const { app, BrowserWindow, session, desktopCapturer } = require('electron');
const path = require('path');

function createWindow() {
    const win = new BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 900,
        minHeight: 600,
        icon: path.join(__dirname, 'assets', 'favicon.png'),
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
    app.setAppUserModelId('us.mayflowerparadise.epigaea');

    // Allow microphone, camera, screen-share, and notification permissions in Electron
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        if (['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'notifications'].includes(permission)) {
            callback(true);
        } else {
            callback(false);
        }
    });

    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
        desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
            if (sources.length > 0) {
                const response = { video: sources[0] };
                if (request.audioRequested) {
                    response.audio = 'loopback';
                }
                callback(response);
            } else {
                callback({});
            }
        }).catch(() => callback({}));
    });

    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
