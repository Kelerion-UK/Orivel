import { test } from "node:test";
import assert from "node:assert/strict";
import { findIPs } from "../client/src/lib/format.js";

const ips = (t) => findIPs(t).map((x) => x.ip);

test("module versions aren't linked as IP addresses", () => {
	assert.deepEqual(ips("*** labeled-response 6.2.7.1 - Labeled response CAP - by UnrealIRCd Team"), []);
	assert.deepEqual(ips("running Orivel v1.4.5.2"), []);
	assert.deepEqual(ips("version 2.0.1.3 installed"), []);
});

test("IPs in services, server notices and logs stay linked", () => {
	assert.deepEqual(ips("Client connecting: Kel (kel@host.example) [1.2.3.4]"), ["1.2.3.4"]);
	assert.deepEqual(ips("G-Line added for *@6.2.7.1 on irc1"), ["6.2.7.1"]);
	assert.deepEqual(ips("NickServ: Kel identified from 8.8.8.8"), ["8.8.8.8"]);
	assert.deepEqual(ips("is connecting from *@host 81.2.69.160 81.2.69.160"), ["81.2.69.160", "81.2.69.160"]);
	assert.deepEqual(ips("[connect] 198.51.100.7 - accepted"), ["198.51.100.7"]);
	assert.deepEqual(ips("Shun on 1.2.3.4 - spam"), ["1.2.3.4"]);
	assert.deepEqual(ips("[services] Kel 1.2.3.4 - set by OperServ"), ["1.2.3.4"]);
});

test("IPs that are part of a hostname (reverse DNS) aren't linked", () => {
	assert.deepEqual(ips("Kel (kel@242.164.159.143.dyn.plus.net)"), []);
	assert.deepEqual(ips("from host-1-2-3-4.example.com and 10.0.0.1.static.isp.net"), []);
	assert.deepEqual(ips("is connecting from 1.2.3.4. Welcome"), ["1.2.3.4"]);
	assert.deepEqual(ips("kel@1.2.3.4"), ["1.2.3.4"]);
});
