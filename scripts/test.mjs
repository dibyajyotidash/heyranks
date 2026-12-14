// Runs the test suite. The tests were written around a ₹849 / $10 price, so that price is pinned here:
// they test the logic, not today's price. The live default is checked in cashfree.test.js with a clean environment.
import { spawnSync } from "node:child_process";
const env = { PRICE_180DAY_INR: "849", PRICE_180DAY_USD: "10", ...process.env };
const r = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), "test/*.test.js"], { stdio: "inherit", env });
process.exit(r.status ?? 1);
