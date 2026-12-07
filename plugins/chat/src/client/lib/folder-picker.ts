type DesktopWindow = Window & { tokamaqChooseProjectFolder?: () => Promise<string | null> };

export function projectFolderPicker() {
  if (typeof window === "undefined") return;
  const desktop = window as DesktopWindow;
  if (typeof desktop.tokamaqChooseProjectFolder === "function")
    return desktop.tokamaqChooseProjectFolder.bind(desktop);
}
