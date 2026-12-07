import { test } from "node:test";
import assert from "node:assert/strict";
import { detectIrcd, operTemplate, toMinutes, fill, missingKeys, maskHelpers, visibleRoles, defaultsForProfile, ACTIONS } from "../client/src/lib/actions.js";

test("detects IRCd families from RPL_MYINFO version", () => {
	assert.equal(detectIrcd("UnrealIRCd-6.1.8"), "unreal");
	assert.equal(detectIrcd("InspIRCd-4"), "inspircd");
	assert.equal(detectIrcd("solanum-1.0-dev"), "solanum");
	assert.equal(detectIrcd("ergo-v2.19.1"), "ergo");
	assert.equal(detectIrcd("weird-ircd"), "generic");
});

test("oper templates adapt to the IRCd", () => {
	assert.equal(operTemplate("gline", "unreal"), "/gline {target} {duration} :{reason}");
	assert.equal(operTemplate("unshun", "unreal"), "/shun -{target}");
	assert.match(operTemplate("gline", "solanum"), /^\/kline \{minutes\}/);
	assert.equal(operTemplate("kill", "ergo"), "/kill {nick} :{reason}");
	assert.equal(operTemplate("shun", "solanum"), null); // not available there
	assert.equal(toMinutes("2h"), "120");
	assert.equal(toMinutes("1d"), "1440");
	assert.equal(toMinutes("0"), "");
});

test("templates and placeholders", () => {
	const t = "/kick {nick} {reason}";
	assert.deepEqual(missingKeys(fill(t, { nick: "bob" }), {}), ["reason"]);
	assert.equal(fill(t, { nick: "bob", reason: "bye" }), "/kick bob bye");
});

test("quiet and account bans follow ISUPPORT", () => {
	const unreal = maskHelpers({ CHANMODES: "beI,k,l,imnst", EXTBAN: "~,acfjmnpqrtCGOST" }, "qaohv");
	assert.equal(unreal.quietMode, "+b");
	assert.equal(unreal.quietPrefix, "~q:");
	assert.equal(unreal.accountban("alice"), "~a:alice");
	const libera = maskHelpers({ CHANMODES: "eIbq,k,flj,CFLMPQRSTcgimnprstuz", EXTBAN: "$,ajrsxz" }, "ov");
	assert.equal(libera.quietMode, "+q");
	assert.equal(libera.quietPrefix, "");
	assert.equal(libera.accountban("alice"), "$a:alice");
});

test("menu profiles", () => {
	assert.deepEqual(visibleRoles("regular", {}), ["regular", "custom"]);
	assert.deepEqual(visibleRoles("auto", { amChanop: true, amOper: false }), ["regular", "chanop", "custom"]);
	assert.deepEqual(visibleRoles("auto", { amChanop: false, amOper: true }), ["regular", "ircop", "custom"]);
	const d = defaultsForProfile("regular");
	assert.equal(d.kick, false);
	assert.equal(d.whois, true);
	assert.ok(ACTIONS.every((a) => a.id && a.role && a.label));
});

test("ban/shun mask choices: IRCCloud by ident, IPv4 /24, IPv6 /64 and /48", async () => {
	const { maskChoices } = await import("../client/src/lib/actions.js");
	const v = (c, o) => maskChoices(c, o).map((x) => x.value);
	// IRCCloud: only ever the person's own uid/sid ident — never IRCCloud's shared hosts, IPs or ranges.
	assert.deepEqual(v({ user: "uid123456", host: "id-123456.lymington.irccloud.com", sharedGateway: true, userObj: { ip: "5.254.36.57" } }), ["uid123456@*"]);
	assert.deepEqual(v({ user: "sid42", host: "CLOAK.IP", sharedGateway: true, userObj: { ip: "5.254.36.57" } }), ["sid42@*"]);
	assert.deepEqual(v({ user: "*", host: "x.irccloud.com", sharedGateway: true, userObj: {} }), [], "ident unknown: nothing rather than a shared mask");
	assert.deepEqual(v({ user: "uid1", sharedGateway: true, userObj: { ip: "5.254.36.57" } }, { ipOnly: true }), []);
	assert.deepEqual(v({ user: "~k", host: "CLOAK.IP", userObj: { ip: "95.214.228.39" } }), ["*@95.214.228.0/24", "*@95.214.228.39", "*@CLOAK.IP"]);
	assert.deepEqual(v({ user: "k", host: "CLOAK.IP", userObj: { ip: "2a00:23c7:1234:5601:abcd::1" } }).slice(0, 2), ["*@2a00:23c7:1234:5601::/64", "*@2a00:23c7:1234::/48"]);
	assert.deepEqual(v({ host: "x", userObj: { ip: "95.214.228.39" } }, { ipOnly: true }), ["95.214.228.0/24", "95.214.228.39"]);
});
