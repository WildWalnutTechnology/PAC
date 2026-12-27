import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./touch.css";
import "./phone.css";

createRoot(document.getElementById("root")!).render(<App />);
