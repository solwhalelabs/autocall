// Buffer must exist before any Solana import is evaluated (ESM imports are hoisted), hence the dynamic import.
import "./polyfills";
import("./boot");
