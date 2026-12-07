import { createWindowState, windowStateStorage } from "@tokamaq/sdk/window-state-host";

export default createWindowState(windowStateStorage("chat", "test"));
