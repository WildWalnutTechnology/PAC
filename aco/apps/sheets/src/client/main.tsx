import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./history.css";
import "./attachments.css";
import "./pictures.css";
import "./phone.css";
import "./phoneLibrary.css";
import "./phoneEditor.css";

createRoot(document.getElementById("root")!).render(<App />);
