import { render } from "preact";
import { App } from "./App";
import "./index.css";
import "./explorer.css";

const root = document.getElementById("app");
if (root) render(<App />, root);
