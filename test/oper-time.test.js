import test from "node:test";
import assert from "node:assert/strict";
import { localTime } from "../server/oper-time.js";

test("local time shows the zone and offset", () => {
	const t = localTime("Europe/Paris", new Date("2026-12-13T18:30:00Z"));
	assert.equal(t, "Sun 13 Dec 2026 19:30:00 GMT+01:00 (Europe/Paris)");
	assert.equal(localTime("Nowhere/Land"), null);
});

