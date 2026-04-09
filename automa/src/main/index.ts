import { app, BrowserWindow, shell } from 'electron';
import { join } from 'node:path';
import { initializeDatabase, closeDatabase } from './db/client';
import { registerIpcHandlers } from './ipc/registerHandlers';
import { closeBrowser } from './services/automation/automationService';
import {
  initializeReliabilityRuntime,
  stopReliabilityScheduler
} from './services/runtimeReliabilityService';

function loadLocalEnv(): void {
  if (typeof process.loadEnvFile !== 'function') {
    return;
  }

  try {
    process.loadEnvFile(join(process.cwd(), '.env'));
  } catch {
    // Local .env file is optional.
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1000,
    minHeight: 700,
    show: false,
    title: 'Automa',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(async () => {
  loadLocalEnv();
  await initializeDatabase();
  await initializeReliabilityRuntime();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', async () => {
  stopReliabilityScheduler();
  await closeBrowser();
  await closeDatabase();
});
