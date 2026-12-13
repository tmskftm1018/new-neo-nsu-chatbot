import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { attachLocalBridge } from "./local-bridge.ts";
import "./style.css";
import "./neo.css";

const web = document.documentElement.dataset.appMode === "web";
attachLocalBridge(web);
createRoot(document.getElementById("root")!).render(<App web={web} />);
