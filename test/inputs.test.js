/**
 * Input handling for what visitors actually type or paste: the website box (normalize) and the one-tap
 * survey. Each row is one real-world value and the expected outcome, so a change in behaviour is visible here.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { normalize } from "../lib/scan.js";

const ACCEPT = [
  ["example.com", "example.com"],
  ["https://Example.COM/", "example.com"],
  ["  www.example.com/about?x=1  ", "www.example.com"],
  ["HTTP://example.co.in", "example.co.in"],
  ["example.com:8080", "example.com"],
  ["EXAMPLE.COM.", "example.com"],              // trailing dot
  ["//example.com", "example.com"],
  ["user:pass@example.com", "example.com"],     // credentials are dropped (only the hostname is used)
  ["example.com/<script>", "example.com"],      // the path is ignored
  ["bücher.de", "xn--bcher-kva.de"],            // international names become punycode
  ["मराठी.भारत", "xn--d2b1ag0dl.xn--h2brj9c"],
  ["93.184.215.14", "93.184.215.14"],           // a public IPv4 address
];
const REJECT = [
  ["", /enter a website/], ["   ", /enter a website/], ["https://", /enter a website/],
  ["localhost", /doesn't look like/], ["example", /doesn't look like/], ["not a website", /doesn't look like/],
  ["a b.com", /doesn't look like/], ["javascript:alert(1)", /doesn't look like/], ["..", /doesn't look like/],
  ["-.com", /doesn't look like/], ["example..com", /doesn't look like/], ["bad-.com", /doesn't look like/],
  [`${"x".repeat(64)}.com`, /doesn't look like/], [`${"a.".repeat(130)}com`, /doesn't look like/], ["example.c0m", /doesn't look like/],
  ["http://[::1]", /doesn't look like/],
  ["ftp://example.com", /http or https/], ["file://etc/passwd.txt", /http or https/],
  ["127.0.0.1", /private network/], ["10.1.2.3", /private network/], ["192.168.1.1", /private network/],
  ["169.254.169.254", /private network/], ["0.0.0.0", /private network/], ["100.64.0.1", /private network/],
  ["[::ffff:127.0.0.1]", /private network/],
];

for (const [input, host] of ACCEPT) {
  test(`website box accepts ${JSON.stringify(input)}`, () => assert.equal(normalize(input).hostname, host));
}
for (const [input, msg] of REJECT) {
  test(`website box rejects ${JSON.stringify(input).slice(0, 40)}`, () => assert.throws(() => normalize(input), msg));
}
