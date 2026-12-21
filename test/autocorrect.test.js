// "Did you mean …?" suggestions for the message box (client/src/lib/autocorrect.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestFix, editDistance, closest } from "../client/src/lib/autocorrect.js";
import { makeCasefold } from "../server/irc/parser.js";
import { COMMANDS } from "../server/commands.js";

const ctx = {
	commands: Object.keys(COMMANDS),
	ircd: "unreal",
	members: ["Osprey", "{bright`star}TK", "pixie", "ChanServ"],
	users: ["Osprey", "{bright`star}TK", "pixie", "driftwood", "Dorian"],
	channels: ["#help", "#opers", "#oper-traffic", "#services"],
	me: "Osprey",
	fold: makeCasefold("ascii"),
};
const fix = (t, c = ctx) => suggestFix(t, c)?.text ?? null;

test("edit distance counts a swapped pair as one edit", () => {
	assert.equal(editDistance("jion", "join"), 1);
	assert.equal(editDistance("idnetify", "identify"), 1);
	assert.equal(editDistance("opsrey", "osprey"), 1);
	assert.equal(editDistance("abc", "xyz"), 3);
});

test("command typos", () => {
	assert.equal(fix("/jion #help"), "/join #help");
	assert.equal(fix("/whios pixie"), "/whois pixie");
	assert.equal(fix("/qeury pixie hello"), "/query pixie hello");
	assert.equal(fix("/join #help"), null, "right as typed");
	assert.equal(fix("/xyzzy"), null, "nothing close: sent to the server as typed");
	assert.equal(fix("/me waves"), null);
	assert.equal(fix("//not a command"), null, "a message starting with a slash");
});

test("the IRCd's own commands are known, so they're not 'corrected'", () => {
	assert.equal(fix("/sajoin pixie #help"), null);
	assert.equal(fix("/spamfilter add -simple p kill - - spam"), null);
	assert.equal(fix("/sajion pixie #help"), "/sajoin pixie #help");
	// An InspIRCd-only command on UnrealIRCd has no close match: left alone.
	assert.equal(fix("/cban #x 1d :reason"), null, "not 'corrected' to /ban: a dropped letter changes the meaning");
	assert.equal(fix("/cabn #x 1d :reason", { ...ctx, ircd: "inspircd" }), "/cban #x 1d :reason");
});

test("services sub-commands (aliases and /msg)", () => {
	assert.equal(fix("/ns idnetify hunter2"), "/ns IDENTIFY hunter2");
	assert.equal(fix("/cs aopp #help add pixie"), "/cs AOP #help add pixie");
	assert.equal(fix("/msg ChanServ flgas #help pixie +o"), "/msg ChanServ FLAGS #help pixie +o");
	assert.equal(suggestFix("/cs aopp #help", ctx).reason, "ChanServ has no AOPP command");
	assert.equal(fix("/cs AOP #help del Osprey"), null);
	assert.equal(fix("/ns identify hunter2"), null);
	assert.equal(fix("/cs zzzzzz"), null, "nothing close");
});

test("nicks and channels from the current window and network", () => {
	assert.equal(fix("/msg pixxe hi"), "/msg pixie hi");
	assert.equal(fix("/whois Dorain"), "/whois Dorian");
	assert.equal(fix("/msg somebodynew hi"), null, "messaging someone Orivel doesn't know is fine");
	assert.equal(fix("/join #hlep"), "/join #help");
	assert.equal(fix("/join #help2"), null, "a new channel that extends a known name isn't a typo");
	assert.equal(fix("/join #brandnew"), null);
	assert.equal(fix("/kick pixei spam"), "/kick pixie spam", "kick only considers people in this channel");
});

test("addressing someone: 'Nick: message'", () => {
	assert.equal(fix("pixei: hello"), "pixie: hello");
	assert.equal(fix("{bright`stra}TK, are you there?"), "{bright`star}TK, are you there?");
	assert.equal(fix("PIXIE: hi"), null, "nicks are case-insensitive");
	assert.equal(fix("note: the meeting moved"), null, "not close to anyone here");
	assert.equal(fix("12:30 works for me"), null);
	assert.equal(fix("see https://example.com"), null);
	assert.equal(fix("just chatting"), null);
	assert.equal(fix("Opsrey: talking to myself"), null, "never suggests my own nick");
});

test("no guessing between equally close names", () => {
	assert.equal(closest("alx", ["alex", "alix"]), null);
	assert.equal(closest("alexx", ["alex", "alix"]), "alex", "a doubled key is a typo");
	assert.equal(closest("alex2", ["alex", "alix"]), null, "any other extension of a known name isn't");
	assert.equal(closest("alxe", ["alex", "alix"]), "alex");
});
