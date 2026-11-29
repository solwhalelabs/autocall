// Test helper: acquires the keeper lock, prints READY (or LOCKED:<msg>), then holds it for HOLD_MS (default: until killed).
import { acquireLock } from "../../src/lock";
try {
  acquireLock(process.argv[2]);
  console.log("READY");
  setTimeout(() => process.exit(0), Number(process.env.HOLD_MS ?? 60_000));
} catch (e) {
  console.log(`LOCKED:${(e as Error).name}:${(e as Error).message}`);
  process.exit(3);
}
