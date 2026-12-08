import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { attachLocalBridge } from "./local-bridge.ts";
import "./style.css";

attachLocalBridge();
createRoot(document.getElementById("root")!).render(<App />);
