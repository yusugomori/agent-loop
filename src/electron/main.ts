import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  net,
  protocol,
  shell
} from "electron";
import { registerAgentLoopIpc } from "./ipc.js";
import {
  customPetAssetHost,
  defaultCustomPetsRoot,
  importedPetAssetHost,
  importedPetAssetScheme
} from "./pets.js";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const appName = "AgentLoop";

let mainWindow: BrowserWindow | null = null;
const ipcRegistration = registerAgentLoopIpc();

app.setName(appName);
app.setAboutPanelOptions({ applicationName: appName });

protocol.registerSchemesAsPrivileged([
  {
    scheme: importedPetAssetScheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true
    }
  }
]);

async function createWindow(): Promise<void> {
  const appIconPath = resolveAppIconPath();

  if (process.platform === "darwin" && appIconPath && app.dock) {
    app.dock.setIcon(appIconPath);
  }

  mainWindow = new BrowserWindow({
    width: 390,
    height: 690,
    minWidth: 340,
    minHeight: 540,
    title: "",
    ...(appIconPath ? { icon: appIconPath } : {}),
    backgroundColor: "#f7f8fb",
    webPreferences: {
      preload: path.join(currentDir, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await mainWindow.loadFile(path.join(currentDir, "../renderer/index.html"));
  }
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(currentDir, "../renderer/assets/brand/agent-loop.png"),
    path.resolve(process.cwd(), "src/electron/renderer/public/assets/brand/agent-loop.png")
  ];

  return candidates.find((candidate) => existsSync(candidate));
}

function installApplicationMenu(): void {
  if (process.platform !== "darwin") {
    return;
  }

  const template: MenuItemConstructorOptions[] = [
    {
      label: appName,
      submenu: [
        { role: "about", label: `About ${appName}` },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: `Hide ${appName}` },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit", label: `Quit ${appName}` }
      ]
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" }
      ]
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  app.setName(appName);
  app.setAboutPanelOptions({ applicationName: appName });
  installApplicationMenu();
  registerImportedPetProtocol();
  await createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  void ipcRegistration.disposeAll();
});

function registerImportedPetProtocol(): void {
  if (protocol.isProtocolHandled(importedPetAssetScheme)) {
    return;
  }

  protocol.handle(importedPetAssetScheme, async (request) => {
    const assetPath = resolveImportedPetAssetPath(request.url);
    if (!assetPath) {
      return new Response("Not found", { status: 404 });
    }

    return net.fetch(pathToFileURL(assetPath).href);
  });
}

function resolveImportedPetAssetPath(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  const assetRoot = assetRootForPetAssetHost(url.hostname);
  if (!assetRoot) {
    return null;
  }

  const relativePath = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const assetPath = path.resolve(assetRoot, relativePath);
  const relativeToRoot = path.relative(assetRoot, assetPath);

  if (
    !relativePath ||
    relativeToRoot.startsWith("..") ||
    path.isAbsolute(relativeToRoot) ||
    path.basename(assetPath) !== "spritesheet.webp"
  ) {
    return null;
  }

  return assetPath;
}

function assetRootForPetAssetHost(hostname: string): string | null {
  if (hostname === importedPetAssetHost) {
    return path.resolve(app.getPath("userData"), "imported-pets");
  }

  if (hostname === customPetAssetHost) {
    return path.resolve(defaultCustomPetsRoot());
  }

  return null;
}
