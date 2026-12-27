#!/usr/bin/env node

// Exercises ../Model.js, which is written as a QML JS module (bare function
// declarations, no exports) and so is loaded here by evaluating it and lifting
// the names out. Also checks the QML sources against the model (every
// Model.<name> and MuxState.<name> exists, every Text is plain text, every
// process argv comes from the model), the manifest, the plugin's layout, and
// that the README's env-file block is the generator's text byte for byte.

const fs = require("fs")
const path = require("path")
const assert = require("assert")

const pluginDir = path.join(__dirname, "..")
const read = f => fs.readFileSync(path.join(pluginDir, f), "utf8")
const source = read("Model.js")
const NAMES = [...new Set([...source.matchAll(/^(?:function\s+(\w+)\s*\(|var\s+(\w+)\s*=)/gm)]
  .map(m => m[1] || m[2]))]
const M = new Function(source + "\nreturn {" + NAMES.join(",") + "}")()

const tests = []
const test = (name, fn) => tests.push([name, fn])

const BIN = "/opt/msi-mux-switch/msi-mux-switch"
const FLAGS = ["--allow-unsupported-hardware", "--allow-unvalidated-bios"]
const SUPPORTED_DMI = { vendor: "Micro-Star International Co., Ltd.", model: "Vector 16 HX AI A2XWIG", board: "MS-15M3", bios: "E15M3IMS.10E" }
const CAPTURE = read("tests/fixtures/debug-discrete.json")
const withFirmware = (over) => {
  const doc = JSON.parse(CAPTURE)
  Object.assign(doc.firmware.value, over)
  return JSON.stringify(doc, null, 2)
}

// ------------------------------------------------------------------ hardware

test("hardware: the allowlisted machine is available, with both override flags", () => {
  const d = M.hardwareDecision(SUPPORTED_DMI)
  assert.deepStrictEqual(d, { state: "available", source: "allowlist", flags: FLAGS, reason: "" })
  // A copy: changing it does not change the constant.
  d.flags.push("--x")
  assert.deepStrictEqual(M.OVERRIDE_FLAGS, FLAGS)
  assert.deepStrictEqual(M.hardwareDecision(SUPPORTED_DMI).flags, FLAGS)
})

test("hardware: NATIVE is the 0.3.0 profile table minus the allowlisted .10E entry", () => {
  assert.deepStrictEqual(M.NATIVE, [
    { model: "Vector 16 HX AI A2XWIG", board: "MS-15M3", bios: "E15M3IMS.116" },
    { model: "Stealth 16Studio A13VG", board: "MS-15F2", bios: "E15F2IMS.10F" }
  ])
  for (const e of M.NATIVE) {
    const d = M.hardwareDecision(Object.assign({ vendor: "Micro-Star International Co., Ltd." }, e))
    assert.deepStrictEqual(d, { state: "available", source: "native", flags: [], reason: "" })
  }
  assert.strictEqual(M.hardwareDecision({ vendor: "MSI", model: "Stealth 16Studio A13VG", board: "MS-15F2", bios: "E15F2IMS.10F" }).source, "native")
})

test("hardware: one allowlist entry, exact", () => {
  assert.deepStrictEqual(M.ALLOWLIST, [{ model: "Vector 16 HX AI A2XWIG", board: "MS-15M3", bios: "E15M3IMS.10E" }])
})

test("hardware: any other MSI machine is unavailable, naming model, board and BIOS", () => {
  const cases = [
    Object.assign({}, SUPPORTED_DMI, { bios: "E15M3IMS.10" }),
    Object.assign({}, SUPPORTED_DMI, { bios: "E15M3IMS.10F" }),
    Object.assign({}, SUPPORTED_DMI, { board: "MS-15M2" }),
    Object.assign({}, SUPPORTED_DMI, { model: "Vector 16 HX AI A2XWIH" }),
    { vendor: "MSI", model: "Raider", board: "MS-1", bios: "X" },
    Object.assign({}, SUPPORTED_DMI, { bios: "e15m3ims.10e" })
  ]
  for (const c of cases) {
    const d = M.hardwareDecision(c)
    assert.strictEqual(d.state, "unavailable", JSON.stringify(c))
    assert.deepStrictEqual(d.flags, [])
    for (const v of [c.model, c.board, c.bios]) assert.ok(d.reason.includes("'" + v + "'"), d.reason)
  }
})

test("hardware: the unavailable reason is plain English", () => {
  const d = M.hardwareDecision({ vendor: "MSI", model: "Raider", board: "MS-1", bios: "X" })
  assert.strictEqual(d.reason, "msi-mux-switch and this plugin have not been tested on this machine (model 'Raider', board 'MS-1', BIOS 'X'), so switching is off.")
})

test("hardware: values are trimmed like the tool does", () => {
  const d = M.hardwareDecision({ vendor: " Micro-Star International Co., Ltd.\n", model: "Vector 16 HX AI A2XWIG \n",
    board: "\tMS-15M3", bios: "E15M3IMS.10E\n" })
  assert.strictEqual(d.source, "allowlist")
})

test("hardware: non-MSI vendors are hidden, whatever the rest says", () => {
  for (const vendor of ["LENOVO", "ASUSTeK COMPUTER INC.", "", "msi", "Micro-Star", "QEMU", " ", "Dell Inc."]) {
    const d = M.hardwareDecision(Object.assign({}, SUPPORTED_DMI, { vendor }))
    assert.strictEqual(d.state, "hidden", vendor)
    assert.deepStrictEqual(d.flags, [])
  }
  assert.strictEqual(M.hardwareDecision(null).state, "hidden")
  assert.strictEqual(M.hardwareDecision({ vendor: "MSI", model: "", board: "", bios: "" }).state, "unavailable")
  assert.strictEqual(M.isMsiVendor("Micro-Star International Co., Ltd."), true)
  assert.strictEqual(M.isMsiVendor("MSI"), true)
})

test("DMI: the read script's answer, and nothing without its end line", () => {
  assert.deepStrictEqual(M.dmiArgv(), ["sh", "-c", M.DMI_SCRIPT, "msi-mux-dmi", "/sys/class/dmi/id"])
  const text = "sys_vendor=Micro-Star International Co., Ltd.\nproduct_name=Vector 16 HX AI A2XWIG\nboard_name=MS-15M3\nbios_version=E15M3IMS.10E\nend\n"
  assert.deepStrictEqual(M.parseDmi(text), SUPPORTED_DMI)
  assert.strictEqual(M.parseDmi(text.replace("end\n", "")), null)
  assert.deepStrictEqual(M.parseDmi("sys_vendor=\nend\n"), { vendor: "", model: "", board: "", bios: "" })
  assert.deepStrictEqual(M.parseDmi("product_name=a=b\nend\n").model, "a=b")
  assert.ok(!/\$\{?[a-z]/i.test(M.DMI_SCRIPT.replace(/\$\(|\$1|\$f|\$v/g, "")), "DMI_SCRIPT uses only $1, $f and $v")
})

// --------------------------------------------------------------- the path

test("binary path: absolute, no .., no newline, no empty or . segment", () => {
  assert.strictEqual(M.binaryPathProblem(BIN), "")
  assert.strictEqual(M.binaryPathProblem("/a"), "")
  assert.strictEqual(M.binaryPathProblem("/opt/a b/$(x);`y`"), "", "shell characters are plain argv here")
  for (const bad of ["", "opt/x", "./x", "~/x", "/opt/../x", "/opt/x..", "/opt/..", "/opt/x\n", "/opt/\nx", "/opt/x\u0000",
    "/opt/x\r", "/", "/opt/", "/opt//x", "/opt/./x", "/" + "a".repeat(4100), null, undefined]) {
    assert.notStrictEqual(M.binaryPathProblem(bad), "", JSON.stringify(bad))
    assert.deepStrictEqual(M.statArgv(bad), [])
    assert.deepStrictEqual(M.debugArgv(bad, []), [])
    assert.deepStrictEqual(M.switchArgv(bad, "discrete", []), [])
  }
  // "" is auto: firstCandidate and autoChoice pick the path.
  assert.strictEqual(M.binaryPathSetting(""), "")
  assert.strictEqual(M.binaryPathSetting(undefined), "")
  assert.strictEqual(M.binaryPathSetting(null), "")
  assert.strictEqual(M.binaryPathSetting(42), "")
  assert.strictEqual(M.binaryPathSetting("/usr/local/bin/msi-mux-switch"), "/usr/local/bin/msi-mux-switch")
  assert.strictEqual(M.binaryPathSetting(BIN), BIN)
  // A bad setting is kept as given (and refused), never replaced by auto.
  assert.strictEqual(M.binaryPathSetting("relative"), "relative")
  assert.strictEqual(M.binaryPathSetting(" "), " ")
  assert.strictEqual(M.USR_BINARY, "/usr/bin/msi-mux-switch")
  assert.strictEqual(M.OPT_BINARY, BIN)
  assert.ok(!("DEFAULT_BINARY" in M), "no single default any more")
})

test("binary path: every ancestor up to /, and stat as an argv array without -L", () => {
  assert.deepStrictEqual(M.ancestorDirs(BIN), ["/opt/msi-mux-switch", "/opt", "/"])
  assert.deepStrictEqual(M.ancestorDirs("/x"), ["/"])
  assert.deepStrictEqual(M.statArgv(BIN), ["stat", "-c", "%u\t%f\t%U\t%n", "--", BIN, "/opt/msi-mux-switch", "/opt", "/"])
  assert.ok(!M.statArgv(BIN).includes("-L"))
})

// --------------------------------------------------------------- ownership

// stat -c '%u\t%f\t%U\t%n' lines.
const st = (uid, rawHex, owner, name) => [uid, rawHex, owner, name].join("\t")
const ROOT_OK = [
  st(0, "81ed", "root", BIN),               // regular file 0755
  st(0, "41ed", "root", "/opt/msi-mux-switch"),
  st(0, "41ed", "root", "/opt"),
  st(0, "416d", "root", "/")                // directory 0555
].join("\n") + "\n"
// A plain mount table (ext4 at /, nothing another account controls on the
// binary's way), as the gate reads it with every stat.
const MI = (name) => read("tests/fixtures/mountinfo-" + name)
const MI_OK = MI("ext4-root")
// fuse.conf as the gate reads it: the fixtures, and the off one (the Arch
// default, user_allow_other commented out) that every other verdict uses.
const FC = (name) => read("tests/fixtures/fuse-conf-" + name)
const FC_OFF = { state: "text", text: FC("off") }
const FC_LINE_OFF = "fuseconf hex " + Buffer.from(FC("off"), "latin1").toString("hex") + "\n"
const verdict = (text) => M.ownershipVerdict(BIN, M.parseStat(text), MI_OK, FC_OFF)
const replaceLine = (text, name, line) => text.split("\n").map(l => l.endsWith("\t" + name) ? line : l).join("\n")

test("stat output parses into type, uid, mode and owner", () => {
  const s = M.parseStat(ROOT_OK)
  assert.deepStrictEqual(s[BIN], { uid: 0, mode: 0o755, type: "file", owner: "root" })
  assert.deepStrictEqual(s["/"], { uid: 0, mode: 0o555, type: "dir", owner: "root" })
  assert.strictEqual(M.parseStat(st(1000, "a1ff", "raul", "/x"))["/x"].type, "symlink")
  assert.strictEqual(M.parseStat(st(0, "21b6", "root", "/dev/null"))["/dev/null"].type, "other")
  assert.strictEqual(M.parseStat(st(0, "81ed", "root", "/a\tb"))["/a\tb"].uid, 0, "a tab in the name is kept")
  assert.deepStrictEqual(M.parseStat("garbage\n\nx\ty\tz\tw\n"), {})
  assert.deepStrictEqual(M.parseStat(""), {})
})

test("ownership: root-owned binary and ancestors, none group/other-writable, pass", () => {
  assert.deepStrictEqual(verdict(ROOT_OK), { ok: true, kind: "ok", reason: "" })
  // 0700 and 0750 are fine; only the write bits matter.
  assert.strictEqual(verdict(replaceLine(ROOT_OK, BIN, st(0, "81c0", "root", BIN))).ok, true)
  assert.strictEqual(verdict(replaceLine(ROOT_OK, "/opt", st(0, "41e8", "root", "/opt"))).ok, true)
})

test("ownership: a user-owned binary is refused, naming the owner", () => {
  const v = verdict(replaceLine(ROOT_OK, BIN, st(1000, "81ed", "raul", BIN)))
  assert.deepStrictEqual(v, { ok: false, kind: "owner", reason: BIN + " is owned by raul, not root." })
  assert.ok(verdict(replaceLine(ROOT_OK, BIN, st(1000, "81ed", "UNKNOWN", BIN))).reason.includes("uid 1000"))
  assert.ok(M.setupHelps(v))
})

test("ownership: group- or other-writable binary is refused", () => {
  for (const raw of ["81fd", "81ef", "81ff", "81f0"]) {
    const v = verdict(replaceLine(ROOT_OK, BIN, st(0, raw, "root", BIN)))
    assert.strictEqual(v.kind, "mode", raw)
    assert.ok(v.reason.includes("writable by group or others"))
  }
})

test("ownership: a symlink is refused, even root-owned", () => {
  const v = verdict(replaceLine(ROOT_OK, BIN, st(0, "a1ff", "root", BIN)))
  assert.strictEqual(v.kind, "symlink")
  assert.strictEqual(v.ok, false)
  assert.deepStrictEqual(M.debugReadArgv(BIN, M.parseStat(replaceLine(ROOT_OK, BIN, st(0, "a1ff", "root", BIN))), MI_OK, FC_OFF, FLAGS), [])
})

test("ownership: a writable or user-owned ancestor is refused, naming it", () => {
  let v = verdict(replaceLine(ROOT_OK, "/opt/msi-mux-switch", st(1000, "41ed", "raul", "/opt/msi-mux-switch")))
  assert.deepStrictEqual(v, { ok: false, kind: "ancestor", reason: "/opt/msi-mux-switch is owned by raul, not root." })
  v = verdict(replaceLine(ROOT_OK, "/opt", st(0, "41ff", "root", "/opt")))
  assert.deepStrictEqual(v, { ok: false, kind: "ancestor", reason: "/opt is writable by group or others." })
  // /tmp-like: sticky, world-writable.
  v = verdict(replaceLine(ROOT_OK, "/opt", st(0, "43ff", "root", "/opt")))
  assert.strictEqual(v.kind, "ancestor")
  v = verdict(replaceLine(ROOT_OK, "/", st(0, "41fd", "root", "/")))
  assert.strictEqual(v.reason, "/ is writable by group or others.")
  v = verdict(replaceLine(ROOT_OK, "/opt", st(0, "a1ff", "root", "/opt")))
  assert.ok(v.reason.includes("/opt is a symbolic link"))
  v = verdict(ROOT_OK.split("\n").filter(l => !l.endsWith("\t/opt")).join("\n"))
  assert.deepStrictEqual(v, { ok: false, kind: "ancestor", reason: "/opt could not be checked." })
})

test("ownership: the machine as it is today (file and folder owned by raul)", () => {
  const today = [st(1000, "81ed", "raul", BIN), st(1000, "41ed", "raul", "/opt/msi-mux-switch"), st(0, "41ed", "root", "/opt"), st(0, "416d", "root", "/")].join("\n")
  const v = verdict(today)
  assert.strictEqual(v.reason, BIN + " is owned by raul, not root.")
  assert.deepStrictEqual(M.debugReadArgv(BIN, M.parseStat(today), MI_OK, FC_OFF, FLAGS), [], "not even the read-only debug read runs it")
})

test("ownership: missing binary, not a file, and a bad setting", () => {
  const missing = ROOT_OK.split("\n").filter(l => !l.endsWith("\t" + BIN)).join("\n")
  assert.deepStrictEqual(verdict(missing), { ok: false, kind: "missing", reason: "msi-mux-switch was not found at " + BIN + "." + " Install it with yay -S msi-gpu-mux-switch-bin, or see the README." })
  assert.strictEqual(M.setupHelps(verdict(missing)), false, "setup.sh refuses a missing binary: it builds and downloads nothing")
  assert.strictEqual(M.MISSING_HINT, "Install it with yay -S msi-gpu-mux-switch-bin, or see the README.")
  assert.ok(read("README.md").includes("\nyay -S " + M.PACKAGE_NAME + "-bin "), "the README's own install command")
  assert.strictEqual(M.setupHelps(verdict(missing), BIN), false)
  assert.deepStrictEqual(M.debugReadArgv(BIN, M.parseStat(missing), MI_OK, FC_OFF, FLAGS), [])
  assert.strictEqual(verdict(replaceLine(ROOT_OK, BIN, st(0, "41ed", "root", BIN))).kind, "notfile")
  const bad = M.ownershipVerdict("relative", {}, MI_OK, FC_OFF)
  assert.strictEqual(bad.kind, "invalid")
  assert.strictEqual(M.setupHelps(bad), false, "setup.sh cannot fix a bad setting")
  assert.strictEqual(M.setupHelps({ ok: true, kind: "ok", reason: "" }), false)
})

test("ownership: a binary under a user mount is refused, whatever stat says", () => {
  for (const m of ["/mnt", "/media", "/run/media", "/run/user"]) {
    const p = m + "/x/msi-mux-switch"
    const all = [st(0, "81ed", "root", p)].concat(M.ancestorDirs(p).map(d => st(0, "41ed", "root", d))).join("\n")
    const v = M.ownershipVerdict(p, M.parseStat(all), MI_OK, FC_OFF)
    assert.strictEqual(v.kind, "mount", p)
    assert.ok(v.reason.startsWith(p + " is under " + m + ", where a user can mount"), v.reason)
    assert.strictEqual(M.setupHelps(v), false, "setup.sh refuses it too")
  }
  assert.strictEqual(M.ownershipVerdict("/run/user/1000/msi-mux-switch", {}, MI_OK, FC_OFF).kind, "mount")
  // Only whole path segments: /mntx and /run/username are not mounts.
  assert.strictEqual(M.userMountOf("/mntx/msi-mux-switch"), "")
  assert.strictEqual(M.userMountOf("/run/username/msi-mux-switch"), "")
  assert.strictEqual(M.userMountOf(BIN), "")
})

// ---------------------------------------------------- choosing the binary

const USR = "/usr/bin/msi-mux-switch"
// The packages' install: a root-owned 0755 file in root-owned /usr/bin.
const USR_OK = [
  st(0, "81ed", "root", USR),
  st(0, "41ed", "root", "/usr/bin"),
  st(0, "41ed", "root", "/usr"),
  st(0, "416d", "root", "/")
].join("\n") + "\n"
const without = (text, name) => text.split("\n").filter(l => !l.endsWith("\t" + name)).join("\n")
// Nothing at /usr/bin/msi-mux-switch, the folders as stat prints them.
const USR_ABSENT = without(USR_OK, USR)
const OPT_MISSING = without(ROOT_OK, BIN)
// A whole gate read (the script's output) of these stat lines.
const gateRead = (stats, tail) => M.parseGateRead(FC_LINE_OFF + stats + "again\n" + stats + "mountinfo\n" + (tail === undefined ? MI_OK + "end\n" : tail))
// What the status read does, as MuxState sequences it: gate the first
// candidate; in auto, move on only when autoChoice says so; the verdict is
// the chosen path's own read's. `reads` maps a path to its gate read; a path
// the sequence never reached is never read.
const choose = (setting, reads) => {
  const seen = []
  const gateOf = (p) => { seen.push(p); return reads[p] || gateRead("") }
  let p = M.firstCandidate(setting)
  let g = gateOf(p)
  const next = M.autoChoice(setting, p, g)
  if (next !== "") { p = next; g = gateOf(p) }
  const v = M.binaryVerdict(setting, p, g.stats, g.mounts, g.fuseConf)
  return { path: p, seen, v, setup: M.setupHelps(v, p) }
}

test("binary choice: a set path is the only one gated; auto starts at /usr/bin", () => {
  assert.strictEqual(M.firstCandidate(""), USR)
  assert.strictEqual(M.firstCandidate(undefined), USR)
  assert.strictEqual(M.firstCandidate(42), USR)
  assert.strictEqual(M.firstCandidate("/x/msi-mux-switch"), "/x/msi-mux-switch")
  assert.strictEqual(M.firstCandidate("relative"), "relative", "kept, and refused as invalid")
  // A set path never moves on, not even a set /usr/bin with nothing there.
  for (const set of ["/x/msi-mux-switch", USR, BIN, "relative"])
    assert.strictEqual(M.autoChoice(set, M.firstCandidate(set), gateRead(USR_ABSENT)), "", set)
  const c = choose(BIN, { [BIN]: gateRead(ROOT_OK), [USR]: gateRead(USR_OK) })
  assert.deepStrictEqual([c.path, c.seen, c.v.ok], [BIN, [BIN], true], "the setting wins over a passing /usr/bin")
  const u = choose(USR, { [USR]: gateRead(USR_ABSENT), [BIN]: gateRead(ROOT_OK) })
  assert.deepStrictEqual([u.path, u.seen, u.v.kind], [USR, [USR], "missing"])
  assert.strictEqual(u.v.reason, "msi-mux-switch was not found at " + USR + "." + " Install it with yay -S msi-gpu-mux-switch-bin, or see the README.", "only the set path is named")
  // A set /opt path that is missing names only itself too.
  const o = choose(BIN, { [BIN]: gateRead(OPT_MISSING) })
  assert.strictEqual(o.v.reason, "msi-mux-switch was not found at " + BIN + "." + " Install it with yay -S msi-gpu-mux-switch-bin, or see the README.")
  assert.strictEqual(o.setup, false, "nothing there for setup.sh to set up")
})

test("binary choice: auto picks /usr/bin when present, else /opt, and names both when neither is", () => {
  let c = choose("", { [USR]: gateRead(USR_OK) })
  assert.deepStrictEqual([c.path, c.seen, c.v], [USR, [USR], { ok: true, kind: "ok", reason: "" }], "/usr/bin only")
  c = choose("", { [USR]: gateRead(USR_ABSENT), [BIN]: gateRead(ROOT_OK) })
  assert.deepStrictEqual([c.path, c.seen, c.v.ok], [BIN, [USR, BIN], true], "/opt only")
  c = choose("", { [USR]: gateRead(USR_OK), [BIN]: gateRead(ROOT_OK) })
  assert.deepStrictEqual([c.path, c.seen, c.v.ok], [USR, [USR], true], "both: /usr/bin, and /opt is never read")
  c = choose("", { [USR]: gateRead(USR_ABSENT), [BIN]: gateRead(OPT_MISSING) })
  assert.deepStrictEqual([c.path, c.seen, c.v], [BIN, [USR, BIN], { ok: false, kind: "missing",
    reason: "msi-mux-switch was not found at /usr/bin/msi-mux-switch or /opt/msi-mux-switch/msi-mux-switch."
      + " Install it with yay -S msi-gpu-mux-switch-bin, or see the README." }], "neither")
  assert.strictEqual(c.setup, false, "no Set up backend for a missing binary, /opt included")
  // The chosen /opt is judged on its own read, like any path.
  c = choose("", { [USR]: gateRead(USR_ABSENT), [BIN]: gateRead(replaceLine(ROOT_OK, BIN, st(1000, "81ed", "raul", BIN))) })
  assert.deepStrictEqual([c.path, c.v.kind, c.v.reason, c.setup], [BIN, "owner", BIN + " is owned by raul, not root.", true])
  // The debug read runs only the path whose own read passed.
  assert.deepStrictEqual(M.debugReadArgv(BIN, gateRead(USR_ABSENT).stats, MI_OK, FC_OFF, FLAGS), [])
})

test("binary choice: anything at /usr/bin, or any doubt about it, keeps /usr/bin and its refusal", () => {
  const present = {
    "user-owned": replaceLine(USR_OK, USR, st(1000, "81ed", "raul", USR)),
    "group-writable": replaceLine(USR_OK, USR, st(0, "81fd", "root", USR)),
    "other-writable": replaceLine(USR_OK, USR, st(0, "81ef", "root", USR)),
    "symlink": replaceLine(USR_OK, USR, st(0, "a1ff", "root", USR)),
    "dangling symlink": replaceLine(USR_OK, USR, st(1000, "a1ff", "raul", USR)),
    "a directory": replaceLine(USR_OK, USR, st(0, "41ed", "root", USR)),
    "a device": replaceLine(USR_OK, USR, st(0, "21b6", "root", USR)),
    "writable /usr/bin": replaceLine(USR_OK, "/usr/bin", st(0, "41ff", "root", "/usr/bin")),
    "user-owned /usr": replaceLine(USR_OK, "/usr", st(1000, "41ed", "raul", "/usr"))
  }
  const doubt = {
    "/usr/bin missing from the read": gateRead(without(USR_ABSENT, "/usr/bin")),
    "/usr/bin a symlink": gateRead(replaceLine(USR_ABSENT, "/usr/bin", st(0, "a1ff", "root", "/usr/bin"))),
    "/usr/bin not a directory": gateRead(replaceLine(USR_ABSENT, "/usr/bin", st(0, "81ed", "root", "/usr/bin"))),
    "/ missing from the read": gateRead(without(USR_ABSENT, "/")),
    "an empty read": M.parseGateRead(""),
    "garbage": M.parseGateRead("garbage\n"),
    "cut short before mountinfo": M.parseGateRead(FC_LINE_OFF + USR_ABSENT + "again\n" + USR_ABSENT),
    "the two stats differ": M.parseGateRead(FC_LINE_OFF + USR_ABSENT + "again\n" + USR_OK + "mountinfo\n" + MI_OK + "end\n"),
    "mount table unread": gateRead(USR_ABSENT, "unread\n"),
    "mount table over the cap": gateRead(USR_ABSENT, "over\n"),
    "mount table cut short": gateRead(USR_ABSENT, MI_OK),
    "fuse.conf line garbled": M.parseGateRead("fuseconf hex 0\n" + USR_ABSENT + "again\n" + USR_ABSENT + "mountinfo\n" + MI_OK + "end\n"),
    // stat's errors are discarded: a folder the user cannot search (EACCES)
    // prints nothing for the name either, so it must not read as absent.
    "/usr/bin not searchable by others": gateRead(replaceLine(USR_ABSENT, "/usr/bin", st(0, "41e8", "root", "/usr/bin"))),
    "/usr not searchable by others": gateRead(replaceLine(USR_ABSENT, "/usr", st(0, "41e8", "root", "/usr"))),
    "/ not searchable by others": gateRead(replaceLine(USR_ABSENT, "/", st(0, "4168", "root", "/"))),
    "/usr/bin not root's": gateRead(replaceLine(USR_ABSENT, "/usr/bin", st(1000, "41ed", "raul", "/usr/bin"))),
    "/usr not root's": gateRead(replaceLine(USR_ABSENT, "/usr", st(1000, "41ed", "raul", "/usr"))),
    "/ not root's": gateRead(replaceLine(USR_ABSENT, "/", st(1000, "416d", "raul", "/"))),
    // Another path's read credited to this one (a late stream end): never absent.
    "a read of /usr/bin/foo": gateRead(USR_ABSENT + st(0, "81ed", "root", "/usr/bin/foo") + "\n"),
    "a read of the /opt path": gateRead(ROOT_OK),
    "a read of a missing /opt path": gateRead(OPT_MISSING),
    "an extra line beside the folders": gateRead(USR_ABSENT + st(0, "41ed", "root", "/opt") + "\n")
  }
  const reads = Object.assign({}, ...Object.entries(present).map(([k, t]) => ({ [k]: gateRead(t) })), doubt)
  for (const [name, g] of Object.entries(reads)) {
    assert.strictEqual(M.autoCandidateAbsent(g), false, name)
    const c = choose("", { [USR]: g, [BIN]: gateRead(ROOT_OK) })
    assert.deepStrictEqual([c.path, c.seen], [USR, [USR]], name + ": no fallback to /opt")
    assert.strictEqual(c.v.ok, false, name + ": refused")
    assert.strictEqual(c.setup, false, name + ": Set up backend is never offered for /usr/bin")
    assert.deepStrictEqual(M.debugReadArgv(USR, g.stats, g.mounts, g.fuseConf, FLAGS), [], name + ": never run")
  }
  // Its own reason, with the package hint where reinstalling fixes it.
  const own = (t) => choose("", { [USR]: gateRead(t) }).v
  assert.deepStrictEqual(own(present["user-owned"]), { ok: false, kind: "owner",
    reason: USR + " is owned by raul, not root. Reinstall the msi-gpu-mux-switch package." })
  assert.strictEqual(own(present["group-writable"]).reason, USR + " is writable by group or others. Reinstall the msi-gpu-mux-switch package.")
  assert.strictEqual(own(present["symlink"]).kind, "symlink")
  assert.strictEqual(own(present["dangling symlink"]).kind, "symlink")
  assert.strictEqual(own(present["a directory"]).kind, "notfile")
  assert.deepStrictEqual(own(present["writable /usr/bin"]), { ok: false, kind: "ancestor", reason: "/usr/bin is writable by group or others." })
  assert.strictEqual(choose("", { [USR]: doubt["/usr/bin missing from the read"] }).v.reason, "msi-mux-switch was not found at " + USR + "."
    + " Install it with yay -S msi-gpu-mux-switch-bin, or see the README.",
    "a read that cannot rule /usr/bin out names only /usr/bin")
  assert.strictEqual(choose("", { [USR]: gateRead(without(USR_OK, "/usr/bin")) }).v.reason, "/usr/bin could not be checked.")
  assert.strictEqual(choose("", { [USR]: doubt["the two stats differ"] }).v.kind, "mount")
  // Only a whole read with /usr/bin a folder and nothing at the name is absent.
  assert.strictEqual(M.autoCandidateAbsent(gateRead(USR_ABSENT)), true)
  assert.strictEqual(M.autoCandidateAbsent(gateRead(USR_OK)), false)
  assert.strictEqual(M.autoCandidateAbsent(null), false)
  assert.strictEqual(M.autoChoice("", BIN, gateRead(USR_ABSENT)), "", "only /usr/bin moves on")
})

test("binary choice: Set up backend is never offered for /usr/bin, set or auto, and still is for /opt", () => {
  const ok = { ok: true, kind: "ok", reason: "" }
  // A missing binary: never offered, anywhere (setup.sh can only say it was
  // not found).
  for (const p of [USR, BIN, "/x/msi-mux-switch", "/opt/x/msi-mux-switch"])
    assert.strictEqual(M.setupHelps({ ok: false, kind: "missing", reason: "x" }, p), false, "missing " + p)
  for (const kind of ["symlink", "notfile", "owner", "mode", "ancestor"]) {
    const v = { ok: false, kind, reason: "x" }
    assert.strictEqual(M.setupHelps(v, USR), false, kind)
    assert.strictEqual(M.setupHelps(v, BIN), true, kind)
    assert.strictEqual(M.setupHelps(v, "/x/msi-mux-switch"), true, kind)
    // Package-managed system folders, /bin and /sbin included (links into
    // /usr on Arch, so "ancestor"): never offered.
    for (const sys of ["/bin/msi-mux-switch", "/sbin/msi-mux-switch", "/usr/sbin/msi-mux-switch",
      "/usr/local/bin/msi-mux-switch", "/usr/lib/msi-mux-switch/msi-mux-switch"])
      assert.strictEqual(M.setupHelps(v, sys), false, kind + " " + sys)
    // Only those folders: a name that merely starts the same still gets it.
    for (const custom of ["/usrx/msi-mux-switch", "/binaries/msi-mux-switch", "/home/raul/bin/msi-mux-switch", "/opt/x/msi-mux-switch"])
      assert.strictEqual(M.setupHelps(v, custom), true, kind + " " + custom)
  }
  assert.strictEqual(M.setupHelps(ok, USR), false)
  assert.strictEqual(M.setupHelps(ok, BIN), false)
  assert.strictEqual(M.setupHelps({ ok: false, kind: "mount", reason: "x" }, BIN), false)
  // A set /usr/bin that fails gets the same answer as auto's.
  const set = choose(USR, { [USR]: gateRead(replaceLine(USR_OK, USR, st(1000, "81ed", "raul", USR))) })
  assert.deepStrictEqual([set.path, set.v.kind, set.setup], [USR, "owner", false])
  assert.ok(set.v.reason.endsWith(" Reinstall the msi-gpu-mux-switch package."))
  // The hint is not added for another path, set or chosen.
  assert.strictEqual(M.binaryVerdict(BIN, BIN, gateRead(replaceLine(ROOT_OK, BIN, st(1000, "81ed", "raul", BIN))).stats, MI_OK, FC_OFF).reason,
    BIN + " is owned by raul, not root.")
  // Mount refusals point at both places.
  assert.strictEqual(M.INSTALL_HINT, "Install msi-mux-switch at /usr/bin/msi-mux-switch (the msi-gpu-mux-switch package) or /opt/msi-mux-switch/msi-mux-switch.")
})

// Root-owned stat lines for a path and every folder above it.
const rootStats = (p) => M.parseStat([st(0, "81ed", "root", p)].concat(M.ancestorDirs(p).map(d => st(0, "41ed", "root", d))).join("\n"))
const mountVerdict = (mounts, p) => M.ownershipVerdict(p || BIN, rootStats(p || BIN), mounts, FC_OFF)

test("mounts: mountinfo lines parse, the optional fields skipped up to the lone -", () => {
  const m = M.parseMountinfo(MI_OK)
  assert.ok(Array.isArray(m) && m.length === 7)
  assert.deepStrictEqual(m[2], { mountPoint: "/", fstype: "ext4", options: ["rw", "relatime"], superOptions: ["rw"] })
  // No optional field, and several.
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / / rw - ext4 /dev/sda1 rw\n")[0].fstype, "ext4")
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / / rw shared:1 master:2 propagate_from:3 unbindable - xfs /dev/sda1 rw\n")[0].fstype, "xfs")
  // The kernel's four escapes in the mount point.
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / /a\\040b\\011c\\012d\\134e rw - ext4 x rw\n")[0].mountPoint, "/a b\tc\nd\\e")
  assert.strictEqual(M.parseMountinfo(MI("space"))[7].mountPoint, "/opt/msi mux-switch")
  assert.strictEqual(M.decodeMountPath("/a\\040b"), "/a b")
  // Any backslash and three octal digits is that byte; anything else after
  // a backslash is unparseable (setup.sh's parser applies the same rule).
  assert.strictEqual(M.decodeMountPath("/a\\041b"), "/a!b")
  assert.strictEqual(M.decodeMountPath("/a\\043b\\1770"), "/a#b\u007f0", "three digits only, the rest is text")
  assert.strictEqual(M.decodeMountPath("/a\\377"), "/a\u00ff")
  assert.strictEqual(M.decodeMountPath("/a\\777"), "/a\u00ff", "one byte, as bash's printf %b")
  for (const bad of ["/a\\b", "/a\\", "/a\\04", "/a\\08x", "/a\\8000", "/a\\x41", "/a\\\\", "/a\\n"])
    assert.strictEqual(M.decodeMountPath(bad), null, bad)
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / / rw - ext4 x rw\n2 1 8:2 / /a\\041 rw - ext4 x rw\n")[1].mountPoint, "/a!")
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / / rw - ext4 x rw\n2 1 8:2 / /a\\x41 rw - ext4 x rw\n"), null, "a non-octal escape")
  // Malformed: no -, too few fields on either side, an empty line inside,
  // a non-absolute mount point, a bad escape, no final newline.
  for (const bad of [
    "", "\n",
    "1 0 8:1 / / rw ext4 /dev/sda1 rw\n",
    "1 0 8:1 / / rw - ext4 /dev/sda1\n",
    "1 0 8:1 / / rw - ext4 /dev/sda1 rw extra\n",
    "1 0 8:1 / - ext4 /dev/sda1 rw\n",
    "1 0 8:1 / / rw - ext4 /dev/sda1 rw\n\n2 1 8:2 / /opt rw - ext4 /dev/sda2 rw\n",
    "x 0 8:1 / / rw - ext4 /dev/sda1 rw\n",
    "1 x 8:1 / / rw - ext4 /dev/sda1 rw\n",
    "-1 0 8:1 / / rw - ext4 /dev/sda1 rw\n",
    "1 0x1 8:1 / / rw - ext4 /dev/sda1 rw\n",
    "1 0 8-1 / / rw - ext4 /dev/sda1 rw\n",
    "1 0 8: / / rw - ext4 /dev/sda1 rw\n",
    ":1 0 8:1 / / rw - ext4 /dev/sda1 rw\n",
    "1 0 a:1 / / rw - ext4 /dev/sda1 rw\n",
    "1 0 8:1:2 / / rw - ext4 /dev/sda1 rw\n",
    "1 0 8:1 / opt rw - ext4 /dev/sda1 rw\n",
    "1 0 8:1 / /a\\9 rw - ext4 /dev/sda1 rw\n",
    "1 0 8:1 / / rw - ext4 /dev/sda1 rw",
    MI("malformed"), MI("empty"), null, undefined, 42
  ]) assert.strictEqual(M.parseMountinfo(bad), null, JSON.stringify(bad))
  assert.strictEqual(M.parseMountinfo("1 0 8:1 / / rw - ext4  rw\n")[0].fstype, "ext4", "an empty source is a field")
})

test("mounts: a FUSE or user_id mount at or above the binary is refused, whatever stat says", () => {
  assert.deepStrictEqual(mountVerdict(MI_OK), { ok: true, kind: "ok", reason: "" }, "plain ext4 root; a FUSE mount elsewhere and fusectl do not count")
  const refused = {
    "fuse-ancestor": ["/opt", "fuse.sshfs"],
    "fuseblk-folder": ["/opt/msi-mux-switch", "fuseblk"],
    "fuse-exact": [BIN, "fuse"]
  }
  for (const [fx, [at, type]] of Object.entries(refused)) {
    const v = mountVerdict(MI(fx))
    assert.strictEqual(v.ok, false, fx)
    assert.strictEqual(v.kind, "mount", fx)
    assert.strictEqual(v.reason, BIN + " is on a " + type + " mount at " + at
      + ", which another account may control. " + M.INSTALL_HINT, fx)
    assert.strictEqual(M.setupHelps(v), false, fx + ": setup.sh cannot fix a mount")
    assert.deepStrictEqual(M.debugReadArgv(BIN, rootStats(BIN), MI(fx), FC_OFF, FLAGS), [], fx + ": the status read never runs it")
  }
  // Not FUSE, but a mount another user's id owns.
  const u = mountVerdict(MI("user-id"))
  assert.deepStrictEqual([u.ok, u.kind, M.setupHelps(u)], [false, "mount", false])
  assert.strictEqual(u.reason, BIN + " is on a mount at /opt owned by user_id 1000, which another account may control. " + M.INSTALL_HINT)
  const line = (mp, opts, type, sup) => "90 1 0:60 / " + mp + " " + opts + " - " + type + " src " + sup
  const withLine = (l) => MI_OK + l + "\n"
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "tmpfs", "rw,user_id=0"))).ok, true, "user_id=0 is root's")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw,user_id=1000", "tmpfs", "rw"))).ok, false, "user_id in the mount options too")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "tmpfs", "rw,user_id=00"))).ok, true, "user_id=00 is a decimal 0")
  // Anything but one or more decimal digits is refused, as is any number
  // but 0 (setup.sh's parser applies the same rule).
  for (const [v, shown] of [["x", "x"], ["", "(empty)"], ["-0", "-0"], ["+0", "+0"], ["0x0", "0x0"], [" 0", null], ["1", "1"], ["01", "01"]]) {
    if (shown === null) continue
    const r = mountVerdict(withLine(line("/opt", "rw", "tmpfs", "rw,user_id=" + v)))
    assert.deepStrictEqual([r.ok, r.kind], [false, "mount"], "user_id=" + JSON.stringify(v))
    assert.strictEqual(r.reason, BIN + " is on a mount at /opt owned by user_id " + shown + ", which another account may control. " + M.INSTALL_HINT)
  }
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw,user_id=", "tmpfs", "rw"))).ok, false, "an empty user_id in the mount options")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "tmpfs", "rw,user_id=0,user_id=1000"))).ok, false, "every user_id counts")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "tmpfs", "rw,group_id=1000,xuser_id=5"))).ok, true, "only the user_id option counts")
  assert.strictEqual(mountVerdict(withLine(line("/", "rw", "fuse.sshfs", "rw"))).ok, false, "a FUSE mount at / covers everything")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "fusectl", "rw"))).ok, true, "fusectl is not FUSE")
  assert.strictEqual(mountVerdict(withLine(line("/opt", "rw", "fuse2", "rw"))).ok, true, "only fuse, fuseblk and fuse.*")
  // Stacked mounts at one point: refused in either order.
  const ext = line("/opt", "rw", "ext4", "rw"), fuse = line("/opt", "rw", "fuse.sshfs", "rw,user_id=1000")
  assert.strictEqual(mountVerdict(MI_OK + ext + "\n" + fuse + "\n").ok, false, "FUSE stacked over ext4")
  assert.strictEqual(mountVerdict(MI_OK + fuse + "\n" + ext + "\n").ok, false, "ext4 stacked over FUSE")
  // A mount point with a space: it covers the path with the space only.
  assert.strictEqual(mountVerdict(MI("space")).ok, true, "/opt/msi mux-switch does not cover " + BIN)
  const spaced = "/opt/msi mux-switch/msi-mux-switch"
  const sv = mountVerdict(MI("space"), spaced)
  assert.strictEqual(sv.ok, false)
  assert.ok(sv.reason.startsWith(spaced + " is on a fuse.sshfs mount at /opt/msi mux-switch,"), sv.reason)
  // Whole path components only.
  assert.strictEqual(mountVerdict(MI("sibling")).ok, true, "/opt/msi-mux-switchX does not cover " + BIN)
  // The existing prefix check still comes first.
  assert.ok(mountVerdict(MI_OK, "/mnt/x/msi-mux-switch").reason.includes("is under /mnt"))
})

test("mounts: an unread, empty, malformed or uncovering mount table refuses (fail safe)", () => {
  const cases = [
    [null, BIN + " could not be checked: /proc/self/mountinfo could not be read."],
    [undefined, BIN + " could not be checked: /proc/self/mountinfo could not be read."],
    [MI("empty"), BIN + " could not be checked: /proc/self/mountinfo could not be parsed."],
    [MI("malformed"), BIN + " could not be checked: /proc/self/mountinfo could not be parsed."],
    ["2 1 8:2 / /opt rw - ext4 /dev/sda2 rw\n", BIN + " could not be checked: /proc/self/mountinfo has no entry for /."],
    ["2 1 8:2 / /home rw - ext4 /dev/sda2 rw\n", BIN + " could not be checked: /proc/self/mountinfo has no entry for /."]
  ]
  for (const [mounts, reason] of cases) {
    const v = mountVerdict(mounts)
    assert.deepStrictEqual(v, { ok: false, kind: "mount", reason: reason }, JSON.stringify(mounts))
    assert.strictEqual(M.setupHelps(v), false)
    assert.deepStrictEqual(M.debugReadArgv(BIN, rootStats(BIN), mounts, FC_OFF, FLAGS), [])
  }
  // The table is checked before stat's answer: a FUSE mount can claim any owner.
  assert.strictEqual(M.ownershipVerdict(BIN, {}, MI("fuse-ancestor"), FC_OFF).kind, "mount")
})

test("gate read: stat, the mount table, stat again in one run, the paths as arguments, the table framed and capped", () => {
  assert.deepStrictEqual(M.gateArgv(BIN), ["timeout", "-k", "1", "3", "bash", "-c", M.GATE_SCRIPT, "msi-mux-gate", M.STAT_FORMAT,
    "/proc/self/mountinfo", "/etc/fuse.conf", BIN, "/opt/msi-mux-switch", "/opt", "/"])
  assert.deepStrictEqual(M.gateArgv("relative"), [])
  assert.deepStrictEqual(M.gateArgv("/opt//x"), [])
  // Nothing but the cap is spliced into the script; stat never follows a link.
  // ${c%/*} is fuse.conf's folder, not a path.
  const spliced = M.GATE_SCRIPT.replace(/head -c 1048577/g, "").replace(/-gt 1048576/g, "").replace(/head -c 65537/g, "")
  assert.ok(!/\d{3,}/.test(spliced) && !/\//.test(spliced.replace(/\/dev\/null/g, "").replace(/\$\{c%\/\*\}/g, "")),
    "no path or other number in the script")
  // The one -L is fuse.conf's existence test; stat never follows a link.
  assert.deepStrictEqual(M.GATE_SCRIPT.match(/-L/g), ["-L"])
  assert.ok(M.GATE_SCRIPT.includes('[ ! -e "$c" ] && [ ! -L "$c" ]; then'), "missing only when neither a file nor a link")
  assert.ok(!/\beval\b|\$\*/.test(M.GATE_SCRIPT))
  assert.strictEqual(M.MOUNTINFO_MAX_BYTES, 1048576)
  // The order the script runs them in: stat, the table read, stat again
  // (the same format and paths), and only then the framing of the table.
  const lines = M.GATE_SCRIPT.split("\n")
  const stats = lines.map((l, i) => [l, i]).filter(([l]) => l === 'stat -c "$f" -- "$@" 2>/dev/null').map(([, i]) => i)
  const read = lines.findIndex(l => /head -c 1048577 -- "\$m"/.test(l))
  assert.strictEqual(stats.length, 2, "two identical stat runs")
  assert.ok(stats[0] < read && read < stats[1], "stat, then the table, then stat again")
  assert.ok(lines.indexOf("printf 'again\\n'") > read && lines.indexOf("printf 'again\\n'") < stats[1])
  assert.ok(lines.indexOf("printf 'mountinfo\\n'") > stats[1], "the table is printed last")
  // What the script prints: stat's lines, "again", the same lines,
  // "mountinfo", the table, "end".
  const read2 = (a, b, tail) => M.parseGateRead(FC_LINE_OFF + a + "again\n" + b + "mountinfo\n" + tail)
  const g = read2(ROOT_OK, ROOT_OK, MI_OK + "end\n")
  assert.deepStrictEqual(g.stats, M.parseStat(ROOT_OK))
  assert.strictEqual(g.mounts, MI_OK)
  assert.deepStrictEqual(M.ownershipVerdict(BIN, g.stats, g.mounts, g.fuseConf), { ok: true, kind: "ok", reason: "" })
  assert.strictEqual(read2(ROOT_OK, ROOT_OK, "end\n").mounts, "", "an empty table (refused by the verdict)")
  // Both stats empty (nothing there): the same answer, the binary missing.
  assert.strictEqual(M.ownershipVerdict(BIN, read2("", "", MI_OK + "end\n").stats, MI_OK, FC_OFF).kind, "missing")
  for (const tail of ["over\n", "unread\n", MI_OK, MI_OK + "en", ""]) {
    const r = read2(ROOT_OK, ROOT_OK, tail)
    assert.strictEqual(r.mounts, null, JSON.stringify(tail.slice(-8)))
    assert.strictEqual(M.ownershipVerdict(BIN, r.stats, r.mounts, r.fuseConf).ok, false)
  }
  // No separator, or only one of the two: nothing is taken from it at all.
  for (const t of [ROOT_OK, "", ROOT_OK + "mountinfo\n" + MI_OK + "end\n", ROOT_OK + "again\n" + ROOT_OK,
    ROOT_OK + "mountinfo\nagain\n" + ROOT_OK + MI_OK + "end\n"])
    assert.deepStrictEqual(M.parseGateRead(FC_LINE_OFF + t), { stats: {}, mounts: null, fuseConf: null }, JSON.stringify(t))
  for (const t of [undefined, null, ""])
    assert.deepStrictEqual(M.parseGateRead(t), { stats: {}, mounts: null, fuseConf: null }, JSON.stringify(t))
  // A marker only counts as a whole line.
  assert.deepStrictEqual(M.parseGateRead(FC_LINE_OFF + ROOT_OK + "xagain\n" + ROOT_OK + "mountinfo\n" + MI_OK + "end\n"),
    { stats: {}, mounts: null, fuseConf: null })
})

test("gate read: two stats that differ in any byte refuse the binary (a FUSE mount detached between them)", () => {
  // The lazy-unmount race: the first stat is a FUSE daemon's forged root
  // answer, the table read after the detach shows no FUSE mount, the second
  // stat reaches the real, user-owned file.
  const forged = ROOT_OK
  const real = replaceLine(ROOT_OK, BIN, st(1000, "81ed", "raul", BIN))
  const changed = [
    [forged, real],
    [real, forged],
    [ROOT_OK, ROOT_OK.replace("\t/opt\n", "\t/opt \n")],
    [ROOT_OK, ""],
    ["", ROOT_OK],
    [ROOT_OK, ROOT_OK + st(0, "41ed", "root", "/") + "\n"],
    [ROOT_OK, replaceLine(ROOT_OK, BIN, st(0, "81ed", "UNKNOWN", BIN))],
    [ROOT_OK, replaceLine(ROOT_OK, "/opt", st(0, "41ec", "root", "/opt"))]
  ]
  const reason = BIN + " or a folder above it changed while it was being checked (stat gave two different answers)."
  for (const [a, b] of changed) {
    const g = M.parseGateRead(FC_LINE_OFF + a + "again\n" + b + "mountinfo\n" + MI_OK + "end\n")
    assert.deepStrictEqual(g.stats, {}, "nothing of either stat is kept")
    assert.strictEqual(g.mounts, M.GATE_CHANGED)
    const v = M.ownershipVerdict(BIN, g.stats, g.mounts, g.fuseConf)
    assert.deepStrictEqual(v, { ok: false, kind: "mount", reason: reason }, JSON.stringify([a, b]))
    assert.strictEqual(M.setupHelps(v), false, "setup.sh cannot fix a race")
    assert.deepStrictEqual(M.debugReadArgv(BIN, g.stats, g.mounts, FC_OFF, FLAGS), [], "the status read never runs it")
    // Even with the first stat's answer taken as it stands.
    assert.strictEqual(M.ownershipVerdict(BIN, M.parseStat(a), g.mounts, FC_OFF).ok, false)
    assert.deepStrictEqual(M.debugReadArgv(BIN, M.parseStat(a), g.mounts, FC_OFF, FLAGS), [])
  }
  // The changed marker is not a table, whatever else holds it.
  assert.strictEqual(M.parseMountinfo(M.GATE_CHANGED), null)
  assert.ok(M.mountProblem(BIN, { changed: true }).includes("changed while it was being checked"))
  assert.ok(M.mountProblem(BIN, { changed: 1 }).includes("could not be read"))
})

// ------------------------------------------------------------- fuse.conf

// What every fixture means, the same as setup.sh's parser on them.
const FC_FIXTURES = { on: true, off: false, commented: false, indented: true, "inline-comment": true, crlf: true,
  "near-miss": false, empty: false }
const fcText = (text) => ({ state: "text", text: text })
const hexLine = (text) => "fuseconf hex " + Buffer.from(text, "latin1").toString("hex") + "\n"

test("fuse.conf: user_allow_other is on only as a line's first token, before any #", () => {
  assert.strictEqual(M.FUSE_CONF_PATH, "/etc/fuse.conf")
  assert.strictEqual(M.FUSE_CONF_MAX_BYTES, 65536)
  for (const [name, on] of Object.entries(FC_FIXTURES)) {
    assert.strictEqual(M.fuseConfAllowsOther(FC(name)), on, name)
    assert.strictEqual(M.fuseConfProblem(fcText(FC(name))), on ? M.FUSE_CONF_ON_TEXT : "", name)
  }
  assert.strictEqual(M.fuseConfAllowsOther("user_allow_other"), true, "a last line without a newline counts")
  assert.strictEqual(M.fuseConfAllowsOther("mount_max = 1000\nuser_allow_other"), true)
  assert.strictEqual(M.fuseConfAllowsOther("\v\f\r user_allow_other\tx\n"), true, "anything after the token is ignored")
  assert.strictEqual(M.fuseConfAllowsOther("user_allow_other#x\n"), true, "a # right after the token")
  for (const off of ["", "\n", "#user_allow_other\n", "x #user_allow_other\n", "user_allow_other_\n", "USER_ALLOW_OTHER\n",
    "user_allow\n", "\u00a0user_allow_other\n", "user-allow-other\n"])
    assert.strictEqual(M.fuseConfAllowsOther(off), false, JSON.stringify(off))
})

test("fuse.conf: missing is off; unread, over the cap, a NUL byte or no answer refuses", () => {
  assert.strictEqual(M.fuseConfProblem({ state: "missing" }), "")
  assert.strictEqual(M.fuseConfProblem({ state: "unread" }), M.FUSE_CONF_UNREAD_TEXT)
  assert.strictEqual(M.fuseConfProblem({ state: "over" }), M.FUSE_CONF_ODD_TEXT)
  assert.strictEqual(M.fuseConfProblem(fcText("a".repeat(65536))), "", "exactly the cap is read")
  assert.strictEqual(M.fuseConfProblem(fcText("a".repeat(65537))), M.FUSE_CONF_ODD_TEXT, "one byte over")
  assert.strictEqual(M.fuseConfProblem(fcText("mount_max = 1000\n\u0000\n")), M.FUSE_CONF_ODD_TEXT, "a NUL byte")
  for (const bad of [undefined, null, "", "missing", 0, [], {}, { state: "text" }, { state: "text", text: 1 }, { state: "on" }])
    assert.strictEqual(M.fuseConfProblem(bad), M.FUSE_CONF_UNCHECKED_TEXT, JSON.stringify(bad))
  // The wording: on names the fix; none tells the user to change modes by hand.
  assert.ok(M.FUSE_CONF_ON_TEXT.startsWith("user_allow_other is turned on in /etc/fuse.conf."))
  assert.ok(M.FUSE_CONF_ON_TEXT.includes("comment out that line"))
  for (const t of [M.FUSE_CONF_ON_TEXT, M.FUSE_CONF_UNREAD_TEXT, M.FUSE_CONF_ODD_TEXT, M.FUSE_CONF_UNCHECKED_TEXT])
    assert.ok(!/chmod|chown|sudo/.test(t), t)
})

test("fuse.conf: the verdict refuses it as a mount, before the mount table, and Set up backend is not offered", () => {
  const ok = rootStats(BIN)
  assert.deepStrictEqual(M.ownershipVerdict(BIN, ok, MI_OK, FC_OFF), { ok: true, kind: "ok", reason: "" })
  assert.deepStrictEqual(M.ownershipVerdict(BIN, ok, MI_OK, { state: "missing" }), { ok: true, kind: "ok", reason: "" })
  const cases = [
    [fcText(FC("on")), M.FUSE_CONF_ON_TEXT],
    [fcText(FC("crlf")), M.FUSE_CONF_ON_TEXT],
    [{ state: "unread" }, M.FUSE_CONF_UNREAD_TEXT],
    [{ state: "over" }, M.FUSE_CONF_ODD_TEXT],
    [fcText("\u0000"), M.FUSE_CONF_ODD_TEXT],
    [undefined, M.FUSE_CONF_UNCHECKED_TEXT],
    [null, M.FUSE_CONF_UNCHECKED_TEXT]
  ]
  for (const [fc, reason] of cases) {
    const v = M.ownershipVerdict(BIN, ok, MI_OK, fc)
    assert.deepStrictEqual(v, { ok: false, kind: "mount", reason: reason }, JSON.stringify(fc))
    assert.strictEqual(M.setupHelps(v), false, "setup.sh refuses it too")
    assert.deepStrictEqual(M.debugReadArgv(BIN, ok, MI_OK, fc, FLAGS), [], "the status read never runs it")
  }
  assert.strictEqual(M.ownershipVerdict(BIN, ok, MI_OK).reason, M.FUSE_CONF_UNCHECKED_TEXT, "a caller that passes none refuses")
  assert.deepStrictEqual(M.debugReadArgv(BIN, ok, MI_OK, FLAGS), [], "the flags in its place refuse too")
  // After the setting and the user mounts, before the table and stat.
  const on = fcText(FC("on"))
  assert.strictEqual(M.ownershipVerdict("relative", ok, MI_OK, on).kind, "invalid")
  assert.ok(M.ownershipVerdict("/mnt/x/msi-mux-switch", rootStats("/mnt/x/msi-mux-switch"), MI_OK, on).reason.includes("is under /mnt"))
  assert.strictEqual(M.ownershipVerdict(BIN, {}, null, on).reason, M.FUSE_CONF_ON_TEXT)
  assert.strictEqual(M.ownershipVerdict(BIN, ok, MI("fuse-ancestor"), on).reason, M.FUSE_CONF_ON_TEXT)
})

test("gate read: fuse.conf comes first, as one hex line its text cannot break", () => {
  const frame = (first) => M.parseGateRead(first + ROOT_OK + "again\n" + ROOT_OK + "mountinfo\n" + MI_OK + "end\n")
  let g = frame("fuseconf missing\n")
  assert.deepStrictEqual(g.fuseConf, { state: "missing" })
  assert.deepStrictEqual(g.stats, M.parseStat(ROOT_OK))
  assert.strictEqual(g.mounts, MI_OK)
  assert.deepStrictEqual(frame("fuseconf unread\n").fuseConf, { state: "unread" })
  assert.deepStrictEqual(frame("fuseconf hex \n").fuseConf, fcText(""), "an empty file")
  for (const name of Object.keys(FC_FIXTURES)) {
    g = frame(hexLine(FC(name)))
    assert.deepStrictEqual(g.fuseConf, fcText(FC(name)), name)
    assert.strictEqual(M.ownershipVerdict(BIN, g.stats, g.mounts, g.fuseConf).ok, !FC_FIXTURES[name], name)
  }
  // Text that holds every marker, a stat line and a fuse.conf line of its own
  // comes through as text and changes nothing else.
  const tricky = "fuseconf missing\nagain\nmountinfo\nend\n" + ROOT_OK + "again\nunread\nover\nuser_allow_other\n"
  g = frame(hexLine(tricky))
  assert.deepStrictEqual(g.fuseConf, fcText(tricky))
  assert.deepStrictEqual(g.stats, M.parseStat(ROOT_OK))
  assert.strictEqual(g.mounts, MI_OK)
  assert.strictEqual(M.ownershipVerdict(BIN, g.stats, g.mounts, g.fuseConf).reason, M.FUSE_CONF_ON_TEXT)
  // Bytes as bytes: a NUL and a high byte decode to one character each.
  assert.deepStrictEqual(frame("fuseconf hex 00ff0a\n").fuseConf, fcText("\u0000\u00ff\n"))
  // Over the cap, judged by the hex's length.
  assert.deepStrictEqual(frame("fuseconf hex " + "61".repeat(65536) + "\n").fuseConf, fcText("a".repeat(65536)))
  assert.deepStrictEqual(frame("fuseconf hex " + "61".repeat(65537) + "\n").fuseConf, { state: "over" })
  // Kept when the two stats differ; the race still refuses.
  g = M.parseGateRead("fuseconf missing\n" + ROOT_OK + "again\n" + "mountinfo\n" + MI_OK + "end\n")
  assert.deepStrictEqual([g.stats, g.mounts, g.fuseConf], [{}, M.GATE_CHANGED, { state: "missing" }])
  // Without the line, or with anything else in its place, nothing is taken.
  const none = { stats: {}, mounts: null, fuseConf: null }
  for (const first of ["", "\n", "fuseconf\n", "fuseconf hex\n", "fuseconf hex 6\n", "fuseconf hex 6G\n", "fuseconf hex 6A\n",
    "fuseconf hex 61 62\n", "fuseconf missing \n", " fuseconf missing\n", "fuseconf Missing\n", "fuseconf on\n",
    "fuseconf hex 61\r\n", "xfuseconf missing\n"])
    assert.deepStrictEqual(frame(first), none, JSON.stringify(first))
  assert.deepStrictEqual(M.parseGateRead("fuseconf missing"), none, "the line unfinished")
  assert.deepStrictEqual(M.parseGateRead(ROOT_OK + "fuseconf missing\n" + ROOT_OK + "again\n" + ROOT_OK + "mountinfo\n" + MI_OK + "end\n"), none,
    "only as the first line")
})

test("gate read: the script reads fuse.conf first, from its own argument, capped", () => {
  const lines = M.GATE_SCRIPT.split("\n")
  assert.deepStrictEqual(lines.slice(0, 3), ["trap '' TERM", "f=$1 m=$2 c=$3", "shift 3"],
    "TERM ignored, so the run lasts until timeout's KILL reaches its whole group")
  const fuse = lines.findIndex(l => /head -c 65537 -- "\$c"/.test(l))
  const firstStat = lines.indexOf('stat -c "$f" -- "$@" 2>/dev/null')
  assert.ok(fuse !== -1 && fuse < firstStat, "fuse.conf before the first stat: the stat-table-stat window is not widened")
  assert.ok(lines.slice(0, firstStat).every(l => !/printf '%s/.test(l)), "its text is never printed raw")
  assert.ok(/od -An -v -tx1 \| tr -d ' \\n'/.test(lines[fuse]) && /set -o pipefail/.test(lines[fuse]))
  assert.strictEqual(M.gateArgv(BIN)[10], M.FUSE_CONF_PATH)
  assert.ok(!M.GATE_SCRIPT.includes("fuse.conf"), "the path is an argument, not text")
})

// The gate script run for real, with fuse.conf's argument pointed at a
// fixture or a scratch file and the scratch folder's own paths stat'ed.
// The real gate argv, timeout included, with a stat that hangs and ignores
// TERM first on PATH: the whole run, that stat included, ends by the KILL
// within GATE_RUN_S + GATE_KILL_AFTER_S, and nothing of it is left.
test("gate read: the real timeout ends a hung stat that ignores TERM, and leaves none behind", () => {
  const { spawnSync } = require("child_process")
  const os = require("os")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msi-mux-gate-to-"))
  try {
    const name = "mmgt" + process.pid
    const sleeper = path.join(dir, name.slice(0, 15))
    fs.copyFileSync(spawnSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim(), sleeper)
    fs.chmodSync(sleeper, 0o755)
    fs.writeFileSync(path.join(dir, "stat"), "#!/bin/sh\ntrap '' TERM\n'" + sleeper + "' 30\n")
    fs.chmodSync(path.join(dir, "stat"), 0o755)
    const argv = M.gateArgv(BIN)
    const t0 = Date.now()
    const r = spawnSync(argv[0], argv.slice(1), { encoding: "latin1", timeout: 20000,
      env: Object.assign({}, process.env, { PATH: dir + ":" + process.env.PATH }) })
    const took = Date.now() - t0
    assert.strictEqual(r.signal, "SIGKILL", "timeout itself is killed with its group: " + r.status + " " + r.signal)
    assert.ok(took >= (M.GATE_RUN_S + M.GATE_KILL_AFTER_S) * 1000 - 300 && took < M.GATE_TIMEOUT_MS, String(took))
    let left = "1"
    for (let i = 0; i < 20 && left !== "0"; i++) {
      left = spawnSync("pgrep", ["-c", "-x", name.slice(0, 15)], { encoding: "utf8" }).stdout.trim()
      if (left !== "0") spawnSync("sleep", ["0.1"])
    }
    assert.strictEqual(left, "0", "no stat survives")
    // What Qt reports for it (a crash, signal 9) reads as the timeout.
    assert.strictEqual(M.gateRunTimedOut(9, 1), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("gate read: the real script on every fuse.conf fixture, a missing, an unreadable and an oversize file", () => {
  const { spawnSync } = require("child_process")
  const os = require("os")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msi-mux-gate-"))
  try {
    const bin = path.join(dir, "msi-mux-switch")
    fs.writeFileSync(bin, "")
    const gate = (conf) => {
      const argv = M.gateArgv(bin)
      assert.strictEqual(argv[10], M.FUSE_CONF_PATH)
      argv[10] = conf
      const r = spawnSync(argv[0], argv.slice(1), { encoding: "latin1", timeout: 20000 })
      assert.strictEqual(r.status, 0, r.stderr)
      return M.parseGateRead(r.stdout)
    }
    const judged = (conf) => {
      const g = gate(conf)
      assert.ok(typeof g.mounts === "string" && g.stats[bin], "the rest of the run is read as before")
      return M.fuseConfProblem(g.fuseConf)
    }
    for (const [name, on] of Object.entries(FC_FIXTURES)) {
      const conf = path.join(pluginDir, "tests/fixtures/fuse-conf-" + name)
      assert.deepStrictEqual(gate(conf).fuseConf, fcText(fs.readFileSync(conf, "latin1")), name)
      assert.strictEqual(judged(conf), on ? M.FUSE_CONF_ON_TEXT : "", name)
    }
    const put = (name, data) => { fs.writeFileSync(path.join(dir, name), data); return path.join(dir, name) }
    assert.strictEqual(judged(put("no-newline", "user_allow_other")), M.FUSE_CONF_ON_TEXT, "no final newline")
    assert.deepStrictEqual(gate(path.join(dir, "absent")).fuseConf, { state: "missing" })
    assert.strictEqual(judged(path.join(dir, "absent")), "", "missing is off")
    // A link whose target cannot be reached is not missing: fusermount may
    // still read it, so it refuses.
    fs.symlinkSync(path.join(dir, "nowhere"), path.join(dir, "dangling"))
    assert.deepStrictEqual(gate(path.join(dir, "dangling")).fuseConf, { state: "unread" }, "a dangling symlink")
    assert.strictEqual(judged(path.join(dir, "dangling")), M.FUSE_CONF_UNREAD_TEXT, "a dangling symlink refuses")
    fs.symlinkSync("loop-b", path.join(dir, "loop-a"))
    fs.symlinkSync("loop-a", path.join(dir, "loop-b"))
    assert.deepStrictEqual(gate(path.join(dir, "loop-a")).fuseConf, { state: "unread" }, "a symlink loop")
    assert.strictEqual(judged(path.join(dir, "loop-a")), M.FUSE_CONF_UNREAD_TEXT, "a symlink loop refuses")
    fs.symlinkSync(path.join(pluginDir, "tests/fixtures/fuse-conf-off"), path.join(dir, "linked"))
    assert.strictEqual(judged(path.join(dir, "linked")), "", "a reachable link is read through")
    assert.deepStrictEqual(gate(path.join(dir, "absent", "x")).fuseConf, { state: "unread" }, "its folder is not there: cannot tell")
    fs.mkdirSync(path.join(dir, "adir"))
    assert.strictEqual(judged(path.join(dir, "adir")), M.FUSE_CONF_UNREAD_TEXT, "a directory")
    assert.deepStrictEqual(gate(put("exact", "a".repeat(65536))).fuseConf, fcText("a".repeat(65536)), "exactly the cap")
    assert.deepStrictEqual(gate(put("big", "a".repeat(65537))).fuseConf, { state: "over" }, "one byte over")
    assert.strictEqual(judged(put("huge", "#\n".repeat(200000) + "user_allow_other\n")), M.FUSE_CONF_ODD_TEXT, "far over")
    assert.strictEqual(judged(put("nul", "mount_max = 1000\n\0user_allow_other\n")), M.FUSE_CONF_ODD_TEXT, "a NUL byte")
    const markers = put("markers", "again\nmountinfo\nend\nfuseconf missing\n")
    assert.strictEqual(gate(markers).mounts.length > 0 && judged(markers), "", "markers in the file break nothing")
    if (process.getuid && process.getuid() === 0) {
      console.log("     (skipped the unreadable case: running as uid 0 reads a mode-000 file)")
    } else {
      const locked = put("locked", FC("off"))
      fs.chmodSync(locked, 0o000)
      assert.deepStrictEqual(gate(locked).fuseConf, { state: "unread" })
      assert.strictEqual(judged(locked), M.FUSE_CONF_UNREAD_TEXT, "exists but cannot be read")
      const shut = path.join(dir, "shut")
      fs.mkdirSync(shut)
      fs.writeFileSync(path.join(shut, "fuse.conf"), FC("on"))
      fs.chmodSync(shut, 0o600)
      assert.deepStrictEqual(gate(path.join(shut, "fuse.conf")).fuseConf, { state: "unread" }, "an unsearchable folder: cannot tell")
      fs.symlinkSync(path.join(shut, "fuse.conf"), path.join(dir, "into-shut"))
      assert.deepStrictEqual(gate(path.join(dir, "into-shut")).fuseConf, { state: "unread" }, "a link into an unsearchable folder")
      assert.strictEqual(judged(path.join(dir, "into-shut")), M.FUSE_CONF_UNREAD_TEXT, "a link into an unsearchable folder refuses")
      fs.symlinkSync(path.join(shut, "absent"), path.join(dir, "into-shut-absent"))
      assert.deepStrictEqual(gate(path.join(dir, "into-shut-absent")).fuseConf, { state: "unread" },
        "a link to a name that may not exist, in an unsearchable folder")
      fs.chmodSync(shut, 0o700)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- commands

test("argv: pgrep for a running msi-mux-switch before a switch; only 'none running' passes", () => {
  assert.deepStrictEqual(M.pgrepArgv(), ["pgrep", "-x", "msi-mux-switch"])
  const a = M.pgrepArgv()
  a.push("x")
  assert.deepStrictEqual(M.pgrepArgv(), ["pgrep", "-x", "msi-mux-switch"], "a copy")
  assert.strictEqual(M.runningProblem(1), "")
  assert.ok(/already running/.test(M.runningProblem(0)))
  for (const code of [2, 3, -1, undefined]) assert.ok(/Could not check/.test(M.runningProblem(code)), String(code))
})

test("argv: the debug read, as the user, with the hardware's flags, under a timeout and the byte cap", () => {
  const command = ["timeout", "-k", "2", "10", BIN, "--debug", "--json"]
  assert.deepStrictEqual(M.debugCommand(BIN, FLAGS), command.concat(FLAGS))
  assert.deepStrictEqual(M.debugCommand(BIN, []), command)
  assert.deepStrictEqual(M.debugArgv(BIN, FLAGS), ["bash", "-c", M.DEBUG_SCRIPT, "msi-mux-debug"].concat(command, FLAGS))
  assert.deepStrictEqual(M.debugArgv(BIN, []), ["bash", "-c", M.DEBUG_SCRIPT, "msi-mux-debug"].concat(command))
  assert.deepStrictEqual(M.debugArgv("relative/msi-mux-switch", FLAGS), [])
  assert.strictEqual(typeof M.binaryPresent, "undefined", "no ungated presence check is left to run the binary on")
  // The script's only spliced text is the cap; the command is "$@".
  assert.strictEqual(M.DEBUG_MAX_BYTES, 1048576)
  const spliced = M.DEBUG_SCRIPT.replace(/head -c 1048577/g, "").replace(/-gt 1048576/g, "")
  assert.ok(!/\d{4,}/.test(spliced), "no other number in the script")
  assert.strictEqual((M.DEBUG_SCRIPT.match(/head -c 1048577 \| tr '\\000' '\\032'/g) || []).length, 2, "both streams capped while read")
  assert.ok(/out=\$\("\$@" 3>&- \| head -c/.test(M.DEBUG_SCRIPT), "the command is \"$@\", read through head")
  assert.ok(!/\beval\b|\$\*/.test(M.DEBUG_SCRIPT))
})

test("argv: the debug read runs the binary only when it passes the switch's ownership gate", () => {
  const ok = M.parseStat(ROOT_OK)
  assert.deepStrictEqual(M.debugReadArgv(BIN, ok, MI_OK, FC_OFF, FLAGS), M.debugArgv(BIN, FLAGS), "root-owned: the usual argv")
  assert.deepStrictEqual(M.debugReadArgv(BIN, ok, MI_OK, FC_OFF, []), M.debugArgv(BIN, []))
  const refused = {
    "owned by uid 1000": replaceLine(ROOT_OK, BIN, st(1000, "81ed", "raul", BIN)),
    "group-writable binary": replaceLine(ROOT_OK, BIN, st(0, "81fd", "root", BIN)),
    "group-writable ancestor": replaceLine(ROOT_OK, "/opt", st(0, "41fd", "root", "/opt")),
    "user-owned ancestor": replaceLine(ROOT_OK, "/opt/msi-mux-switch", st(1000, "41ed", "raul", "/opt/msi-mux-switch")),
    "symlinked binary": replaceLine(ROOT_OK, BIN, st(0, "a1ff", "root", BIN)),
    "symlinked ancestor": replaceLine(ROOT_OK, "/opt", st(0, "a1ff", "root", "/opt")),
    "ancestor not stat'ed": ROOT_OK.split("\n").filter(l => !l.endsWith("\t/opt")).join("\n"),
    "missing binary": ROOT_OK.split("\n").filter(l => !l.endsWith("\t" + BIN)).join("\n")
  }
  for (const [why, text] of Object.entries(refused)) {
    assert.strictEqual(M.ownershipVerdict(BIN, M.parseStat(text), MI_OK, FC_OFF).ok, false, why)
    assert.deepStrictEqual(M.debugReadArgv(BIN, M.parseStat(text), MI_OK, FC_OFF, FLAGS), [], why)
  }
  for (const m of M.USER_MOUNTS) {
    const p = m + "/x/msi-mux-switch"
    const all = M.parseStat([st(0, "81ed", "root", p)].concat(M.ancestorDirs(p).map(d => st(0, "41ed", "root", d))).join("\n"))
    assert.deepStrictEqual(M.debugReadArgv(p, all, MI_OK, FC_OFF, FLAGS), [], p + ": a user mount, whatever stat says")
  }
  assert.deepStrictEqual(M.debugReadArgv(BIN, {}, MI_OK, FC_OFF, FLAGS), [], "no stat, no read")
  assert.deepStrictEqual(M.debugReadArgv(BIN, undefined, MI_OK, FC_OFF, FLAGS), [])
  assert.deepStrictEqual(M.debugReadArgv(BIN, ok, null, FC_OFF, FLAGS), [], "no mount table, no read")
  assert.deepStrictEqual(M.debugReadArgv(BIN, ok, MI("fuse-ancestor"), FC_OFF, FLAGS), [], "a FUSE mount on the way, no read")
  assert.deepStrictEqual(M.debugReadArgv("relative/msi-mux-switch", ok, MI_OK, FC_OFF, FLAGS), [])
})

test("argv: pkexec switch, exact array, no shell", () => {
  assert.deepStrictEqual(M.switchArgv(BIN, "mshybrid", FLAGS),
    ["pkexec", "--disable-internal-agent", BIN, "mshybrid", "--json", "--allow-unsupported-hardware", "--allow-unvalidated-bios"])
  assert.deepStrictEqual(M.switchArgv(BIN, "discrete", []), ["pkexec", "--disable-internal-agent", BIN, "discrete", "--json"])
  assert.deepStrictEqual(M.switchArgv(BIN, "integrated", []), ["pkexec", "--disable-internal-agent", BIN, "integrated", "--json"])
  for (const bad of ["", "ms-hybrid", "hybrid", "Discrete", "dgpu", "--debug", "discrete; reboot", null]) assert.deepStrictEqual(M.switchArgv(BIN, bad, []), [], String(bad))
  const odd = "/opt/a b/$(rm -rf ~)/msi"
  assert.deepStrictEqual(M.switchArgv(odd, "discrete", []).slice(2, 3), [odd], "an odd path stays one argv element")
  assert.ok(!M.switchArgv(BIN, "discrete", FLAGS).some(a => a === "sh" || a === "bash" || a === "-c"))
})

test("argv: shutdown is omarchy-system shutdown; setup runs setup.sh with the path as an argument", () => {
  assert.deepStrictEqual(M.SHUTDOWN_ARGV, ["omarchy-system", "shutdown"])
  const dir = "/home/u/.config/omarchy/plugins/io.github.rsd.msi-mux"
  assert.deepStrictEqual(M.setupArgv(dir, BIN), ["omarchy-launch-tui", "--app-id=TUI.float", "bash", "-c", M.SETUP_SCRIPT,
    "msi-mux-setup", dir + "/setup.sh", BIN])
  assert.ok(!M.SETUP_SCRIPT.includes("/opt") && !M.SETUP_SCRIPT.includes("setup.sh\""), "nothing interpolated into the script")
  assert.ok(M.SETUP_SCRIPT.includes("bash -- \"$1\" \"$2\"") && M.SETUP_SCRIPT.includes("Press Enter to close"))
  assert.deepStrictEqual(M.setupArgv("", BIN), [])
  assert.deepStrictEqual(M.setupArgv(dir, "x/../y"), [])
  assert.strictEqual(M.pluginDirFromUrl("file://" + dir.replace(/\./g, "%2E") + "/manifest.json"), dir)
  assert.strictEqual(M.pluginDirFromUrl("file:///a/../b/manifest.json"), "")
  assert.strictEqual(M.pluginDirFromUrl("http://x/manifest.json"), "")
})

// ---------------------------------------------------------------- debug read

test("debug: the real capture (Discrete, nothing pending)", () => {
  const d = M.parseDebug(CAPTURE, "", 0)
  assert.deepStrictEqual(d, { ok: true, error: "", current: "discrete", target: "discrete", pending: false,
    modes: ["discrete", "mshybrid", "integrated"] })
})

test("debug: pending (target differs from current)", () => {
  const d = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid", selected_target_value: 0 }), "", 0)
  assert.strictEqual(d.ok, true)
  assert.strictEqual(d.current, "discrete")
  assert.strictEqual(d.target, "mshybrid")
  assert.strictEqual(d.pending, true)
  assert.strictEqual(M.pendingText(d.target), "MSHybrid after full shutdown")
  const rec = { bootId: "", target: "mshybrid" }
  assert.strictEqual(M.summary(d, false, rec), "Discrete → MSHybrid after shutdown")
  assert.strictEqual(M.summary(d, false, null), "Discrete active, MSHybrid selected")
  assert.strictEqual(M.summary(d), "Discrete active, MSHybrid selected")
  // Short enough for the hero line: selected is no longer than staged.
  for (const cur of M.MODES) for (const tgt of M.MODES) {
    if (cur === tgt) continue
    const read = { ok: true, error: "", current: cur, target: tgt, pending: true, modes: M.MODES }
    const staged = M.summary(read, false, { bootId: "", target: tgt })
    assert.ok(staged.length <= 36 && /after shutdown$/.test(staged), staged)
    const selected = M.summary(read, false, null)
    assert.ok(selected.length <= 36 && !/shut ?down/i.test(selected), selected)
  }
  assert.strictEqual(M.barState({ available: true, debug: d }).badge, true)
})

test("debug: null modes are unknown and never pending", () => {
  for (const over of [{ current_mode: null }, { selected_target_mode: null }, { current_mode: null, selected_target_mode: null }, { current_mode: "turbo" }]) {
    const d = M.parseDebug(withFirmware(over), "", 0)
    assert.strictEqual(d.ok, true)
    assert.strictEqual(d.pending, false, JSON.stringify(over))
  }
  const d = M.parseDebug(withFirmware({ current_mode: null }), "", 0)
  assert.strictEqual(d.current, "")
  assert.strictEqual(M.summary(d), "Current mode not recognised")
  assert.strictEqual(M.barState({ available: true, debug: d }).icon, M.ICON.unknown)
})

test("debug: available modes follow the firmware's flags", () => {
  assert.deepStrictEqual(M.parseDebug(withFirmware({ integrated_supported: false }), "", 0).modes, ["discrete", "mshybrid"])
  assert.deepStrictEqual(M.parseDebug(withFirmware({ discrete_supported: false, integrated_supported: false }), "", 0).modes, ["mshybrid"])
  assert.deepStrictEqual(M.parseDebug(withFirmware({ new_switch_supported: false }), "", 0).modes, [])
})

test("debug: firmware unavailable, malformed JSON, and a failed run", () => {
  const doc = JSON.parse(CAPTURE)
  doc.firmware = { available: false, error: "read EFI variable: No such file or directory" }
  let d = M.parseDebug(JSON.stringify(doc), "", 0)
  assert.strictEqual(d.ok, false)
  assert.strictEqual(d.error, "The firmware's GPU mode could not be read: read EFI variable: No such file or directory")
  d = M.parseDebug(JSON.stringify(Object.assign(doc, { firmware: { available: true } })), "", 0)
  assert.strictEqual(d.ok, false)
  for (const bad of ["", "{", "[]", "null", "42", CAPTURE.slice(0, 200), "{\"event\":\"x\"}\n{\"event\":\"y\"}"]) {
    d = M.parseDebug(bad, "", 0)
    assert.strictEqual(d.ok, false, bad)
    assert.notStrictEqual(d.error, "")
  }
  const err = "{\"event\":\"error\",\"level\":\"error\",\"message\":\"unsupported hardware: model 'X', board 'Y', BIOS 'Z'; use the explicit override only for a deliberate read-only capture\"}\n"
  d = M.parseDebug("", err, 1)
  assert.strictEqual(d.ok, false)
  assert.ok(d.error.startsWith("unsupported hardware: model 'X'"))
  d = M.parseDebug(CAPTURE, "", 1)
  assert.strictEqual(d.ok, false, "a non-zero exit is a failure even with a document")
  assert.ok(d.error.includes("exit status 1"))
  assert.strictEqual(M.parseDebug("", "", -1).ok, false)
  assert.strictEqual(M.summary(M.emptyDebug()), "Reading the GPU mode…")
  // No read runs while the backend is refused: the mode is unknown, not being read.
  assert.strictEqual(M.summary(M.emptyDebug(), true), "GPU mode unknown")
  assert.strictEqual(M.summary(M.emptyDebug(), false), "Reading the GPU mode…")
  // A refused backend outweighs an earlier good read: its mode is no longer trusted.
  const okRead = { ok: true, error: "", current: "mshybrid", target: "mshybrid", pending: false, modes: M.MODES }
  assert.strictEqual(M.summary(okRead, false), "Current: MSHybrid")
  assert.strictEqual(M.summary(okRead, true), "GPU mode unknown")
  assert.strictEqual(M.summary(Object.assign({}, okRead, { pending: true, target: "integrated" }), true), "GPU mode unknown")
})

// What DEBUG_SCRIPT prints for a command's stdout, stderr and status.
const framed = (out, err, status) => [out + "\nstatus " + status + "\n", err + "\nend\n"]

test("debug read: the script's framing is unwrapped, then parseDebug", () => {
  const [out, err] = framed(CAPTURE, "", 0)
  assert.deepStrictEqual(M.parseDebugRead(out, err, 0), M.parseDebug(CAPTURE, "", 0))
  assert.strictEqual(M.parseDebugRead(out, err, 0).ok, true)
  // The tool's own status and error line come through.
  const e = "{\"event\":\"error\",\"level\":\"error\",\"message\":\"boom\"}\n"
  assert.strictEqual(M.parseDebugRead(...framed("", e, 1), 0).error, "boom")
  assert.strictEqual(M.parseDebugRead(...framed(CAPTURE, "", 3), 0).error, "msi-mux-switch --debug failed (exit status 3).")
  // A body that holds a line like the script's: only the last line counts.
  assert.strictEqual(M.parseDebugRead(...framed("status 0", "", 0), 0).error, "msi-mux-switch --debug gave no readable answer.")
})

test("debug read: over the cap on either stream is refused unread, whatever else is there", () => {
  for (const [out, err] of [["\nover\n", "\nend\n"], [framed(CAPTURE, "", 0)[0], "\nover\n"], ["\nover\n", "\nover\n"],
      ["\nover\n", ""]]) {
    const d = M.parseDebugRead(out, err, 0)
    assert.strictEqual(d.ok, false)
    assert.strictEqual(d.error, "msi-mux-switch --debug printed more than 1 MiB; not read.")
  }
})

test("debug read: the timeout's statuses read as no answer in time", () => {
  for (const code of [124, 137]) {
    const d = M.parseDebugRead(...framed("", "", code), 0)
    assert.deepStrictEqual(d, Object.assign(M.emptyDebug(), { error: "msi-mux-switch --debug did not answer within 10 s." }))
  }
})

test("debug read: an unfinished read (no trailer, a cut trailer, the script failing) is an error", () => {
  const [out, err] = framed(CAPTURE, "", 0)
  for (const [o, e, code] of [[CAPTURE, "", 0], [out, "", 0], ["", err, 0], [out.slice(0, -1), err, 0], [out, err.slice(0, -1), 0],
      [out, err, -1], [out, err, 1], [CAPTURE + "\nstatus x\n", err, 0], [CAPTURE + "\nstatus 1234\n", err, 0], [undefined, null, 0]]) {
    const d = M.parseDebugRead(o, e, code)
    assert.strictEqual(d.ok, false, JSON.stringify([String(o).slice(-12), e, code]))
    assert.ok(/did not finish \(exit status/.test(d.error), d.error)
  }
})

test("debug: output over 1 MiB is refused unread", () => {
  const big = CAPTURE + " ".repeat(M.DEBUG_MAX_CHARS)
  const d = M.parseDebug(big, "", 0)
  assert.strictEqual(d.ok, false)
  assert.ok(/more than 1 MiB/.test(d.error))
  assert.strictEqual(M.parseDebug(CAPTURE, "x".repeat(M.DEBUG_MAX_CHARS + 1), 0).ok, false)
  assert.strictEqual(M.DEBUG_MAX_CHARS, 1048576)
  assert.strictEqual(M.parseDebug(CAPTURE, "", 0).ok, true)
})

// ------------------------------------------------------------ switch events

const ev = (event, message, data) => JSON.stringify({ event, message, data: data === undefined ? null : data })
const warn = (event, message) => JSON.stringify({ event, level: "warning", message, data: null })
const errLine = (message) => JSON.stringify({ event: "error", level: "error", message })
const SUCCESS_RUN = [
  ev("current_mode", "Current mode: discrete", { mode: "discrete", value: 1 }),
  ev("available_modes", "Available modes", { modes: ["ms-hybrid", "discrete", "integrated"] }),
  ev("selected_mode", "Selected mode: ms-hybrid", { mode: "ms-hybrid", value: 0 }),
  ev("shutdown_required", "A full shutdown is required", { automatic_shutdown: false }),
  ev("confirmation_skipped", "JSON mode", { json_mode: true }),
  warn("bitlocker_reminder", "Suspend BitLocker before switching"),
  ev("preflight", "preflight", { data_byte1: "0x00", apply_ready: false }),
  ev("rollback_record", "rollback", { path: "/root/.local/state/msi-gpu-mux/backups/x.json" }),
  ev("target_staged", "staged", { byte5_before: "0x35", byte5_after: "0x34" }),
  ev("trigger", "trigger", { data_byte1_before: "0x00", address: "0x1", value: "0x1" }),
  ev("apply_ready", "ready", { data_byte1: "0x01", apply_ready: true }),
  ev("acknowledgement", "ack", { address: "0x1", value: "0x1" }),
  ev("success", "Mode 'ms-hybrid' is staged and the firmware apply handshake succeeded.\nSave all work, close applications, then perform a full shutdown manually.",
    { mode: "ms-hybrid", value: 0, manual_shutdown_required: true, verification_command: "msi-mux-switch --debug" })
]
const fold = (lines) => lines.reduce((r, l) => M.applySwitchLine(r, l), M.newSwitchRun())

test("events: one JSON line each; anything else is not an event", () => {
  assert.deepStrictEqual(M.parseEventLine(ev("success", "ok", { mode: "discrete" })), { event: "success", level: "", message: "ok", data: { mode: "discrete" } })
  assert.deepStrictEqual(M.parseEventLine(errLine("boom")), { event: "error", level: "error", message: "boom", data: null })
  for (const bad of ["", "   ", "error: boom", "Selected mode: discrete", "[1]", "{", "{\"message\":\"x\"}", "{\"event\":5}", "null", undefined])
    assert.strictEqual(M.parseEventLine(bad), null, String(bad))
  assert.strictEqual(M.parseEventLine("  " + ev("x", "y") + "\r").event, "x")
})

test("events: a full run ends in success and offers the shutdown", () => {
  const run = fold(SUCCESS_RUN)
  assert.strictEqual(run.success, true)
  assert.deepStrictEqual(run.warnings, [], "the BitLocker reminder is not shown")
  const o = M.switchOutcome(run, 0, "mshybrid")
  assert.deepStrictEqual(o, { kind: "success", message: "MSHybrid is staged. It takes effect after a full shutdown.", warning: "", offerShutdown: true })
  // Folding appends to the run it was given (no copy per line).
  const before = M.newSwitchRun()
  assert.strictEqual(M.applySwitchLine(before, ev("success", "x")), before)
  assert.strictEqual(before.success, true)
})

test("events: a run stays bounded (500 events, 20 messages, long lines unparsed)", () => {
  const r = M.newSwitchRun()
  for (let i = 0; i < 2000; i++) M.applySwitchLine(r, ev("tick" + i, "x"))
  assert.strictEqual(r.events.length, 500)
  assert.strictEqual(r.events[499], "tick1999", "the latest events are kept")
  for (let i = 0; i < 100; i++) M.applySwitchLine(r, errLine("e" + i))
  for (let i = 0; i < 100; i++) M.applySwitchLine(r, warn("w", "w" + i))
  assert.strictEqual(r.errors.length, 20)
  assert.strictEqual(r.errors[0], "e0", "the first errors are kept")
  assert.strictEqual(r.warnings.length, 20)
  M.applySwitchLine(r, errLine("x".repeat(100000)))
  assert.strictEqual(r.errors.length, 20)
  const long = M.newSwitchRun()
  M.applySwitchLine(long, errLine("y".repeat(70000)))
  assert.deepStrictEqual([long.errors.length, long.other], [0, 1], "a line over 64 KiB is not parsed")
  assert.ok(long.firstOther.length <= 501)
  const msg = M.newSwitchRun()
  M.applySwitchLine(msg, errLine("z".repeat(2000)))
  assert.ok(msg.errors[0].length <= 501 && msg.errors[0].endsWith("…"))
})

// Cuts a text into chunks of n characters, as the raw SplitParser does.
const chunks = (text, n) => {
  const out = []
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n))
  return out
}
// Every line a stream's chunks produce, the tail included.
const splitAll = (parts) => {
  const buf = M.newLineBuffer()
  const lines = []
  for (const p of parts) lines.push(...M.splitChunk(buf, p))
  const tail = M.flushLine(buf)
  if (tail !== null) lines.push(tail)
  return lines
}

test("lines: a line split over several chunks comes out whole", () => {
  const buf = M.newLineBuffer()
  assert.deepStrictEqual(buf, { text: "", over: false })
  const line = ev("success", "ok")
  assert.deepStrictEqual(M.splitChunk(buf, line.slice(0, 5)), [])
  assert.deepStrictEqual(M.splitChunk(buf, line.slice(5, 12)), [])
  assert.deepStrictEqual(M.splitChunk(buf, line.slice(12) + "\n" + "next"), [line])
  assert.deepStrictEqual(M.splitChunk(buf, "\n"), ["next"])
  assert.strictEqual(M.flushLine(buf), null, "the output ended with \\n")
  for (const n of [1, 7, 100, 65536])
    assert.deepStrictEqual(splitAll(chunks(SUCCESS_RUN.join("\n") + "\n", n)), SUCCESS_RUN, "chunks of " + n)
})

test("lines: empty lines are kept; only \\n separates", () => {
  const buf = M.newLineBuffer()
  assert.deepStrictEqual(M.splitChunk(buf, "a\n\n\nb\r\nc\rd\n"), ["a", "", "", "b\r", "c\rd"])
  assert.deepStrictEqual(M.splitChunk(buf, "\n"), [""])
  assert.deepStrictEqual(M.splitChunk(buf, ""), [])
  assert.strictEqual(M.flushLine(buf), null)
})

test("lines: the unterminated tail is flushed; a trailing \\n leaves nothing", () => {
  const buf = M.newLineBuffer()
  assert.strictEqual(M.flushLine(buf), null, "nothing came")
  assert.deepStrictEqual(M.splitChunk(buf, "one\ntwo"), ["one"])
  assert.strictEqual(M.flushLine(buf), "two")
  assert.deepStrictEqual(buf, { text: "", over: false }, "the flush resets the buffer")
  assert.strictEqual(M.flushLine(buf), null)
  M.splitChunk(buf, "three\n")
  assert.strictEqual(M.flushLine(buf), null)
})

test("lines: an overlong line is capped at MAX_LINE_CHARS + 1 and rejected; the next line is intact", () => {
  const CAP = M.MAX_LINE_CHARS + 1
  assert.strictEqual(M.MAX_LINE_CHARS, 65536)
  const huge = "{" + "x".repeat(5 * 65536)
  // The next event in the same chunk as the end of the huge line.
  const parts = chunks(huge, 65536)
  parts[parts.length - 1] += "\n" + ev("success", "ok") + "\n"
  const buf = M.newLineBuffer()
  const lines = []
  for (const p of parts) {
    lines.push(...M.splitChunk(buf, p))
    assert.ok(buf.text.length <= CAP, "the buffer stays bounded: " + buf.text.length)
  }
  assert.strictEqual(M.flushLine(buf), null)
  assert.strictEqual(lines.length, 2)
  assert.strictEqual(lines[0], huge.slice(0, CAP))
  assert.strictEqual(lines[0].length, CAP)
  const run = fold(lines)
  assert.deepStrictEqual([run.other, run.events], [1, ["success"]], "the capped line is not an event")
  // The next event in the following chunk; the huge line is a JSON event
  // that would parse if it were not too long.
  const event = ev("error", "y".repeat(3 * 65536))
  assert.ok(M.parseEventLine(event))
  const lines2 = splitAll(chunks(event, 65536).concat(["\n" + ev("unchanged", "same")]))
  assert.deepStrictEqual(lines2.map(l => l.length), [CAP, ev("unchanged", "same").length])
  const run2 = fold(lines2)
  assert.deepStrictEqual([run2.other, run2.errors, run2.events], [1, [], ["unchanged"]])
  // A line of exactly MAX_LINE_CHARS stays whole and is parsed.
  const exact = ev("success", "z".repeat(M.MAX_LINE_CHARS - ev("success", "").length))
  assert.strictEqual(exact.length, M.MAX_LINE_CHARS)
  assert.deepStrictEqual(splitAll(chunks(exact + "\n", 4096)), [exact])
  assert.strictEqual(fold([exact]).success, true)
})

test("lines: an overlong unterminated tail is flushed capped; many chunks stay bounded", () => {
  const CAP = M.MAX_LINE_CHARS + 1
  const buf = M.newLineBuffer()
  const piece = "a".repeat(65536)
  for (let i = 0; i < 200; i++) {
    assert.deepStrictEqual(M.splitChunk(buf, piece), [])
    assert.strictEqual(buf.text.length, Math.min(CAP, 65536 * (i + 1)))
  }
  assert.strictEqual(buf.over, true)
  assert.strictEqual(M.flushLine(buf), piece + "a")
  assert.deepStrictEqual(buf, { text: "", over: false })
  // A "\n" ends the dropped part; what follows starts fresh.
  M.splitChunk(buf, piece + piece)
  assert.deepStrictEqual(M.splitChunk(buf, piece + "\nok"), [piece + "a"])
  assert.strictEqual(M.flushLine(buf), "ok")
})

test("lines: chunked output gives the same outcome as whole lines", () => {
  const runs = [
    [SUCCESS_RUN, 0, "mshybrid"],
    [["No authentication agent found."], 127, "discrete"],
    [[], 126, "discrete"],
    [[], -1, "discrete"],
    [SUCCESS_RUN.slice(0, 4), 9, "mshybrid"],
    [SUCCESS_RUN.slice(0, 4).concat([errLine("apply-ready is already set before any write; refusing")]), 1, "integrated"],
    [["noise", "", ev("unchanged", "same")], 0, "discrete"]
  ]
  for (const [lines, code, mode] of runs) {
    const whole = M.switchOutcome(fold(lines), code, mode, "staged")
    for (const n of [1, 3, 64, 65536]) {
      for (const end of ["\n", ""]) {
        const out = splitAll(chunks(lines.join("\n") + (lines.length ? end : ""), n))
        assert.deepStrictEqual(M.switchOutcome(fold(out), code, mode, "staged"), whole, code + " in chunks of " + n + " end " + JSON.stringify(end))
      }
    }
  }
})

test("events: the refusal while a switch is staged is the plain sentence; other errors stay raw", () => {
  assert.strictEqual(M.STAGED_LOCK_TEXT, "A switch was accepted and is staged. A full shutdown applies it; until then the firmware may refuse another one.")
  assert.strictEqual(M.STAGED_REFUSED_TEXT, "The switch was refused: an earlier one is already staged. A full shutdown applies it.")
  // The real tool's refusal, after the events it prints before Get_AP.
  const refusal = SUCCESS_RUN.slice(0, 6).concat([errLine("apply-ready is already set before any write; refusing an ambiguous transition")])
  const o = M.switchOutcome(fold(refusal), 1, "integrated", "staged")
  assert.deepStrictEqual(o, { kind: "error", message: M.STAGED_REFUSED_TEXT, warning: "", offerShutdown: false, lock: true })
  // The same refusal with a mode selected but not known to be staged.
  assert.strictEqual(M.SELECTED_REFUSED_TEXT, "The switch was refused: the firmware still has a switch in progress. A full shutdown clears it.")
  assert.deepStrictEqual(M.switchOutcome(fold(refusal), 1, "integrated", "selected"),
    { kind: "error", message: M.SELECTED_REFUSED_TEXT, warning: "", offerShutdown: false, lock: true })
  // The same refusal with nothing staged: a leftover firmware flag.
  assert.strictEqual(M.FIRMWARE_FLAG_TEXT, "The firmware still has a switch in progress. A full shutdown clears it.")
  for (const staged of ["", undefined, true])
    assert.deepStrictEqual(M.switchOutcome(fold(refusal), 1, "integrated", staged),
      { kind: "error", message: M.FIRMWARE_FLAG_TEXT, warning: "", offerShutdown: false, lock: true }, String(staged))
  // Only that error: a neighbour stays raw.
  const other = M.switchOutcome(fold([errLine("apply-ready never asserted after the trigger")]), 1, "integrated")
  assert.strictEqual(other.message, "apply-ready never asserted after the trigger")
  assert.strictEqual(other.lock, undefined, "only the apply-ready refusal is a lock")
  // No "cancelled" kind is left.
  assert.ok(!/"cancelled"/.test(source))
  assert.strictEqual(M.switchOutcome.length, 4, "run, exit status, mode, selection; no isCancel parameter")
})

test("events: unchanged is a no-op", () => {
  const run = fold([SUCCESS_RUN[0], SUCCESS_RUN[1], ev("unchanged", "The machine is already in discrete mode. No state was changed.", { mode: "discrete", value: 1 })])
  const o = M.switchOutcome(run, 0, "discrete")
  assert.strictEqual(o.kind, "unchanged")
  assert.strictEqual(o.offerShutdown, false)
})

test("events: an error event is shown; exit 1", () => {
  const run = fold([SUCCESS_RUN[0], SUCCESS_RUN[1], SUCCESS_RUN[2], SUCCESS_RUN[3], errLine("AC power is required for a GPU mode transition")])
  const o = M.switchOutcome(run, 1, "mshybrid")
  assert.deepStrictEqual(o, { kind: "error", message: "AC power is required for a GPU mode transition", warning: "", offerShutdown: false })
})

test("events: cli_error (usage, exit 2) is shown", () => {
  const run = fold([JSON.stringify({ event: "cli_error", level: "error", message: "error: unexpected argument '--x'" })])
  const o = M.switchOutcome(run, 2, "discrete")
  assert.strictEqual(o.kind, "error")
  assert.strictEqual(o.message, "error: unexpected argument '--x'")
})

test("events: trigger_sent_before_failure is a prominent warning", () => {
  const run = fold(SUCCESS_RUN.slice(0, 10).concat([
    warn("trigger_sent_before_failure", "the EC apply trigger was sent before failure; save work and perform a manual full shutdown"),
    errLine("acknowledgement timed out")]))
  assert.strictEqual(run.triggerSent, true)
  const o = M.switchOutcome(run, 1, "mshybrid")
  assert.strictEqual(o.kind, "error")
  assert.strictEqual(o.message, "acknowledgement timed out")
  assert.strictEqual(o.warning, M.TRIGGER_WARNING)
  assert.ok(/save your work/i.test(o.warning) && /full shutdown/.test(o.warning))
  // Also kept when pkexec reports 126/127 afterwards (it cannot, but the
  // warning must never be dropped).
  assert.strictEqual(M.switchOutcome(run, 126, "mshybrid").warning, M.TRIGGER_WARNING)
})

test("events: other warnings are appended; non-JSON lines are ignored", () => {
  const run = fold(["Sourcing something", "", "   "].concat(SUCCESS_RUN.slice(0, 9), [
    warn("target_restored", "the previous target was restored"), errLine("trigger failed")]))
  assert.strictEqual(run.other, 1)
  const o = M.switchOutcome(run, 1, "mshybrid")
  assert.strictEqual(o.message, "trigger failed the previous target was restored")
  // Garbage around a full run changes nothing.
  const noisy = fold(["garbage", "{not json"].concat(SUCCESS_RUN, ["trailing text"]))
  assert.strictEqual(M.switchOutcome(noisy, 0, "mshybrid").kind, "success")
})

test("events: success needs both the success event and exit 0", () => {
  assert.strictEqual(M.switchOutcome(fold(SUCCESS_RUN), 1, "mshybrid").kind, "error")
  const noSuccess = M.switchOutcome(fold(SUCCESS_RUN.slice(0, -1)), 0, "mshybrid")
  assert.strictEqual(noSuccess.kind, "error")
  assert.strictEqual(noSuccess.message, "msi-mux-switch did not report success.")
  assert.strictEqual(M.switchOutcome(fold(SUCCESS_RUN.concat([errLine("late")])), 0, "mshybrid").kind, "error")
  assert.strictEqual(M.switchOutcome(M.newSwitchRun(), 0, "mshybrid").offerShutdown, false)
})

test("events: pkexec 126 is authentication cancelled, 127 not authorized", () => {
  let o = M.switchOutcome(M.newSwitchRun(), 126, "discrete")
  assert.strictEqual(o.kind, "auth-cancelled")
  assert.ok(/authentication cancelled/i.test(o.message))
  o = M.switchOutcome(M.newSwitchRun(), 127, "discrete")
  assert.strictEqual(o.kind, "not-authorized")
  assert.strictEqual(o.message, "Not authorized to switch the GPU mode. Nothing was changed.")
  // pkexec's own reason (its first non-JSON line) is shown with it.
  const run = fold(["Error executing command as another user: No authentication agent found.", "second line"])
  o = M.switchOutcome(run, 127, "discrete")
  assert.strictEqual(o.kind, "not-authorized")
  assert.strictEqual(o.message, "Not authorized to switch the GPU mode. Nothing was changed. pkexec said: Error executing command as another user: No authentication agent found.")
  o = M.switchOutcome(M.newSwitchRun(), -1, "discrete")
  assert.strictEqual(o.message, "pkexec could not be started. Nothing was changed.")
})

// ------------------------------------------------------------------- AC

test("AC: the Mains supply's online value", () => {
  assert.deepStrictEqual(M.acArgv(), ["sh", "-c", M.AC_SCRIPT, "msi-mux-ac", "/sys/class/power_supply"])
  assert.ok(!/ADP1/.test(M.AC_SCRIPT), "the supply name is not hard-coded")
  assert.strictEqual(M.parseAc("mains 1\nend\n"), true)
  assert.strictEqual(M.parseAc("mains 0\nend\n"), false)
  assert.strictEqual(M.parseAc("mains 0\nmains 1\nend\n"), true)
  assert.strictEqual(M.parseAc("mains \nend\n"), false)
  assert.strictEqual(M.parseAc("end\n"), null, "no Mains supply")
  assert.strictEqual(M.parseAc("mains 1\n"), null, "no end line")
  assert.strictEqual(M.parseAc(""), null)
  assert.strictEqual(M.acText(false), "On battery. Connect AC power — the switch requires it.")
})

// ------------------------------------------------------------ what to show

const view = (over) => Object.assign({ available: true, unavailableReason: "", busy: false, ac: true,
  debug: M.parseDebug(CAPTURE, "", 0) }, over || {})
const rowOf = (rows, mode) => rows.find(r => r.mode === mode)
// A remembered success for a mode, as MuxState keeps it.
const stagedRec = (mode) => ({ bootId: BOOT, target: mode })

test("rows: three modes with descriptions; the current one has no button", () => {
  const rows = M.modeRows(view())
  assert.deepStrictEqual(rows.map(r => r.mode), ["discrete", "mshybrid", "integrated"])
  for (const r of rows) assert.ok(r.description.length > 10 && r.label !== "Unknown")
  assert.strictEqual(rowOf(rows, "discrete").action, "")
  assert.strictEqual(rowOf(rows, "discrete").status, "Current mode.")
  assert.deepStrictEqual([rowOf(rows, "mshybrid").action, rowOf(rows, "mshybrid").enabled], ["switch", true])
  assert.deepStrictEqual([rowOf(rows, "integrated").action, rowOf(rows, "integrated").enabled], ["switch", true])
  assert.strictEqual(M.switchBlocker(view()), "")
})

test("rows: a selected mode that is not the current one keeps Switch, staged or not; so does the third mode", () => {
  for (const target of ["ms-hybrid", "integrated"]) {
    const d = M.parseDebug(withFirmware({ selected_target_mode: target }), "", 0)
    assert.strictEqual(d.pending, true)
    const mode = M.modeFromJson(target)
    for (const [staged, status] of [[null, "Selected but not active."], [stagedRec(mode), "Staged: takes effect after a full shutdown."]]) {
      for (const [ac, enabled, reason] of [[true, true, ""], [false, false, "Needs AC power."]]) {
        const v = view({ debug: d, staged: staged, ac: ac })
        const rows = M.modeRows(v), why = target + " " + status + " " + ac
        const current = rowOf(rows, "discrete")
        assert.deepStrictEqual([current.action, current.enabled, current.status, current.reason], ["", false, "Current mode.", ""], why)
        const sel = rowOf(rows, mode)
        assert.deepStrictEqual([sel.action, sel.buttonText, sel.enabled, sel.status, sel.reason], ["switch", "Switch", enabled, status, reason], why)
        const third = rows.find(r => r.mode !== "discrete" && r.mode !== mode)
        assert.deepStrictEqual([third.action, third.enabled, third.status, third.reason], ["switch", enabled, "", reason], why)
        assert.strictEqual(M.switchBlocker(v) === "", ac, why + ": a request is refused only for AC")
      }
    }
  }
  assert.ok(!/"cancel"|Cancel pending/.test(source), "no cancel action kind left")
})

test("rows: on battery, unknown AC, busy, unavailable or unread: every button disabled, with the reason", () => {
  const cases = [
    [{ ac: false }, "Connect AC power — the switch requires it."],
    [{ ac: null }, M.AC_UNKNOWN_TEXT],
    [{ busy: true }, "A switch is in progress."],
    [{ available: false, unavailableReason: BIN + " is owned by raul, not root." }, BIN + " is owned by raul, not root."],
    [{ debug: M.emptyDebug() }, "Reading the GPU mode…"],
    [{ debug: M.parseDebug("{", "", 0) }, "msi-mux-switch --debug gave no readable answer."]
  ]
  for (const [over, reason] of cases) {
    assert.strictEqual(M.switchBlocker(view(over)), reason)
    for (const r of M.modeRows(view(over))) assert.strictEqual(r.enabled, false, JSON.stringify(over) + " " + r.mode)
  }
})

test("rows: a backend that refuses the read (0.2.0 on the native .10F machine) blocks every switch with its message", () => {
  const msg = "unsupported hardware: model 'Stealth 16Studio A13VG', board 'MS-15F2'; use the explicit override only for a deliberate read-only capture"
  const d = M.parseDebugRead(...framed("", JSON.stringify({ event: "error", level: "error", message: msg }) + "\n", 1), 0)
  assert.deepStrictEqual([d.ok, d.error], [false, msg])
  for (const over of [{}, { ac: false }, { busy: true }]) {
    assert.strictEqual(M.switchBlocker(view(Object.assign({ debug: d }, over))), msg, JSON.stringify(over))
    for (const r of M.modeRows(view(Object.assign({ debug: d }, over)))) assert.strictEqual(r.enabled, false, r.mode)
  }
})

test("rows: each disabled button carries its own short reason; enabled ones none", () => {
  const cases = [
    [{ ac: false }, "Needs AC power."],
    [{ ac: null }, "Needs AC power (state unknown)."],
    [{ busy: true }, "Wait for the switch in progress."],
    [{ available: false, unavailableReason: BIN + " is owned by raul, not root." }, "Unavailable: see above."],
    [{ debug: M.emptyDebug() }, "Waiting for the GPU mode."]
  ]
  for (const [over, reason] of cases) {
    const rows = M.modeRows(view(over))
    for (const m of ["mshybrid", "integrated"]) assert.strictEqual(rowOf(rows, m).reason, reason, JSON.stringify(over) + " " + m)
    if (over.debug === undefined) assert.strictEqual(rowOf(rows, "discrete").reason, "", "the current mode gives no reason")
  }
  for (const r of M.modeRows(view())) assert.strictEqual(r.reason, "")
})

test("rows: descriptions are one short line each", () => {
  for (const m of M.MODES) assert.ok(M.MODE_DESCRIPTIONS[m].length <= 50, m + ": " + M.MODE_DESCRIPTIONS[m])
  assert.ok(M.MODE_DESCRIPTIONS.discrete.length <= 32 && M.MODE_DESCRIPTIONS.integrated.length <= 32)
})

test("rows: a mode the firmware does not offer has no button", () => {
  const d = M.parseDebug(withFirmware({ integrated_supported: false }), "", 0)
  const r = rowOf(M.modeRows(view({ debug: d })), "integrated")
  assert.deepStrictEqual([r.action, r.enabled, r.status, r.reason], ["", false, "", "Not offered by this firmware."])
})

test("bar: greyed when unavailable or unread; badge whenever the selected mode is not the current one", () => {
  assert.deepStrictEqual(M.barState(view()), { icon: M.ICON.discrete, dimmed: false, badge: false })
  assert.strictEqual(M.barState(view({ available: false })).dimmed, true)
  assert.strictEqual(M.barState(view({ debug: M.emptyDebug() })).dimmed, true)
  assert.strictEqual(M.barState(view({ debug: M.emptyDebug() })).badge, false)
  const d = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  for (const staged of [null, stagedRec("mshybrid")]) assert.strictEqual(M.barState(view({ debug: d, staged: staged })).badge, true)
  assert.strictEqual(M.tooltipText(view({ debug: d })), "MSI GPU MUX: Discrete\nMSHybrid selected, not active")
  assert.strictEqual(M.tooltipText(view({ debug: d, staged: stagedRec("mshybrid") })), "MSI GPU MUX: Discrete\nMSHybrid after full shutdown")
  assert.strictEqual(M.tooltipText(view()), "MSI GPU MUX: Discrete")
  assert.strictEqual(M.tooltipText(view({ unavailableReason: "why" })), "MSI GPU MUX: Discrete\nwhy")
  assert.ok(M.isPending("discrete", "mshybrid") && !M.isPending("discrete", "discrete") && !M.isPending("", "discrete") && !M.isPending("discrete", ""))
})

test("dialogs: the mode and the full shutdown are named; Integrated warns unless turned off", () => {
  for (const m of M.MODES) {
    const msg = M.confirmMessage(m, true)
    assert.ok(msg.startsWith("Switch to " + M.modeLabel(m) + "?") && msg.includes("takes effect after a full shutdown"), msg)
  }
  assert.ok(/external screens/.test(M.confirmMessage("integrated", true)))
  assert.ok(/external screens/.test(M.confirmMessage("integrated", undefined)))
  assert.ok(!/external screens/.test(M.confirmMessage("integrated", false)))
  assert.ok(!/external screens/.test(M.confirmMessage("discrete", true)))
  // No cancel and no replace wording: the firmware may refuse either.
  assert.strictEqual(M.confirmMessage.length, 2, "no isCancel or staged-target parameter")
  for (const m of M.MODES) assert.ok(!/cancel|replaces/i.test(M.confirmMessage(m, true)), m)
  // The backend's own reminder (recovery_key_warning): the recovery key, off this laptop.
  for (const m of M.MODES) for (const w of [true, false]) {
    const msg = M.confirmMessage(m, w)
    assert.ok(msg.includes("\n\n" + M.RECOVERY_KEY_TEXT), m + " " + w)
    assert.ok(/recovery key/.test(M.RECOVERY_KEY_TEXT) && /off this laptop/.test(M.RECOVERY_KEY_TEXT))
  }
  assert.strictEqual(M.warnSetting(undefined), true)
  assert.strictEqual(M.warnSetting(false), false)
  assert.ok(/Shut down now/.test(M.SHUTDOWN_MESSAGE) && /full shutdown/.test(M.SHUTDOWN_MESSAGE))
  // One dialog, two texts: a staged switch, or a leftover firmware flag.
  assert.strictEqual(M.shutdownMessage("staged"), M.SHUTDOWN_MESSAGE)
  assert.strictEqual(M.shutdownMessage(""), M.SHUTDOWN_MESSAGE)
  assert.strictEqual(M.shutdownMessage(undefined), M.SHUTDOWN_MESSAGE)
  const flag = M.shutdownMessage("flag")
  assert.strictEqual(flag, M.SHUTDOWN_FLAG_MESSAGE)
  for (const msg of [M.SHUTDOWN_MESSAGE, flag]) {
    assert.ok(/Shut down now/.test(msg) && /full shutdown/.test(msg) && /save your work/.test(msg), msg)
    assert.ok(msg.includes("The laptop may power itself back on afterwards; that's normal."), msg)
  }
  assert.ok(/firmware still has a switch in progress/.test(flag) && !/staged/.test(flag))
})

test("lock line: staged, selected, leftover firmware flag, or nothing", () => {
  const rec = stagedRec("mshybrid")
  const staged = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  const clean = M.parseDebug(CAPTURE, "", 0)
  assert.strictEqual(staged.pending, true)
  assert.strictEqual(clean.pending, false)
  const lockOut = { kind: "error", message: M.FIRMWARE_FLAG_TEXT, warning: "", offerShutdown: false, lock: true }
  const otherOut = { kind: "error", message: "x", warning: "", offerShutdown: false }
  const none = { kind: "", text: "", urgent: false }
  assert.deepStrictEqual(M.lockNotice({ debug: staged, staged: rec, outcome: null, busy: false }), { kind: "staged", text: M.STAGED_LOCK_TEXT, urgent: false })
  assert.deepStrictEqual(M.lockNotice({ debug: staged, staged: rec, outcome: lockOut, busy: false }), { kind: "staged", text: M.STAGED_REFUSED_TEXT, urgent: true },
    "a refusal while staged: the line says it, once, in the error colour")
  assert.deepStrictEqual(M.lockNotice({ debug: staged, staged: rec, outcome: lockOut, busy: true }), { kind: "staged", text: M.STAGED_LOCK_TEXT, urgent: false })
  // No success remembered: selected but not active.
  const selected = { kind: "selected", text: "MSHybrid is selected but not active. Use Switch to request it again.", urgent: false }
  assert.deepStrictEqual(M.lockNotice({ debug: staged, outcome: null, busy: false }), selected)
  assert.deepStrictEqual(M.lockNotice({ debug: staged, outcome: otherOut, busy: false }), selected, "another error is shown below, not here")
  assert.deepStrictEqual(M.lockNotice({ debug: staged, outcome: lockOut, busy: false }), { kind: "selected", text: M.SELECTED_REFUSED_TEXT, urgent: true },
    "the refusal is said here, in the error colour")
  assert.deepStrictEqual(M.lockNotice({ debug: staged, outcome: lockOut, busy: true }), selected)
  // Shut down now goes with a staged switch and the leftover flag only.
  assert.deepStrictEqual(["staged", "flag", "selected", ""].map(k => M.offersShutdown({ kind: k })), [true, true, false, false])
  assert.strictEqual(M.offersShutdown(null), false)
  // A confirmed shutdown is checked again when it would run.
  const may = (o) => M.mayShutDown(Object.assign({ debug: staged, staged: rec, outcome: null, busy: false }, o))
  assert.strictEqual(may({}), true, "staged this boot")
  assert.strictEqual(may({ busy: true }), false, "a second switch is running")
  assert.strictEqual(may({ staged: null }), false, "selected only: no success this boot")
  assert.strictEqual(may({ staged: null, outcome: lockOut }), false, "refused while selected")
  assert.strictEqual(may({ staged: null, outcome: { kind: "success" } }), true, "a success with no boot id")
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: lockOut, busy: false }), { kind: "flag", text: M.FIRMWARE_FLAG_TEXT, urgent: true },
    "nothing staged but the firmware refused: the leftover flag")
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: lockOut, busy: true }), none, "a new run hides the old refusal")
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: otherOut, busy: false }), none)
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: null, busy: false }), none)
  assert.deepStrictEqual(M.lockNotice(null), none)
  assert.deepStrictEqual(M.lockNotice({ debug: Object.assign({}, staged, { ok: false }), outcome: null }), none, "an unread state shows no line")
})

test("selected, not active: the line never contradicts the result or the rows beside it", () => {
  const d = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  const clean = M.parseDebug(CAPTURE, "", 0)
  const none = { kind: "", text: "", urgent: false }
  const plain = { kind: "selected", text: "MSHybrid is selected but not active.", urgent: false }
  const run = lines => lines.reduce(M.applySwitchLine, M.newSwitchRun())
  // Refused while selected, then a read that failed: still that refusal, with
  // no shutdown offered; the leftover flag's refusal keeps its own line.
  const refusal = run([JSON.stringify({ event: "error", level: "error", message: M.STAGED_LOCK_ERROR + "; refusing" })])
  const refused = { kind: "selected", text: M.SELECTED_REFUSED_TEXT, urgent: true }
  for (const debug of [d, Object.assign({}, d, { ok: false }), M.emptyDebug(), clean]) {
    const n = M.lockNotice({ debug: debug, outcome: M.switchOutcome(refusal, 1, "mshybrid", "selected") })
    assert.deepStrictEqual(n, refused)
    assert.strictEqual(M.offersShutdown(n), false)
  }
  assert.deepStrictEqual(M.lockNotice({ debug: M.emptyDebug(), outcome: M.switchOutcome(refusal, 1, "mshybrid", "") }),
    { kind: "flag", text: M.FIRMWARE_FLAG_TEXT, urgent: true })
  // A success shown with no record for the read's target (the read is from
  // before it, or no boot id could be read): the result alone says it. The
  // rows keep their status.
  const success = M.switchOutcome(run(['{"event":"success","message":"ok"}']), 0, "integrated", "selected")
  assert.strictEqual(success.kind, "success")
  assert.deepStrictEqual(M.lockNotice({ debug: d, outcome: success, staged: null }), none)
  assert.deepStrictEqual(M.lockNotice({ debug: d, outcome: success, staged: stagedRec("integrated") }), none)
  assert.strictEqual(M.lockNotice({ debug: d, outcome: success, staged: stagedRec("mshybrid") }).kind, "staged")
  assert.strictEqual(M.modeRows(view({ debug: d, outcome: success })).find(r => r.mode === "mshybrid").status, "Selected but not active.")
  // A failure past the trigger says to shut down: Switch is not the advice.
  const triggered = M.switchOutcome(run(['{"event":"trigger_sent_before_failure","level":"warning","message":"t"}',
    '{"event":"error","level":"error","message":"boom"}']), 1, "mshybrid", "selected")
  assert.strictEqual(triggered.warning, M.TRIGGER_WARNING)
  assert.deepStrictEqual(M.lockNotice({ debug: d, outcome: triggered }), plain)
  // The selected mode is not offered: its row has no Switch to point at.
  const notOffered = Object.assign({}, d, { modes: d.modes.filter(m => m !== "mshybrid") })
  assert.strictEqual(M.modeRows(view({ debug: notOffered })).find(r => r.mode === "mshybrid").action, "")
  assert.deepStrictEqual(M.lockNotice({ debug: notOffered, outcome: null }), plain)
})

test("selected, not active: nothing shown promises that a shutdown applies it", () => {
  const d = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  const v = view({ debug: d, outcome: null })
  const shown = [M.summary(d, false, null), M.tooltipText(v), M.lockNotice(v).text, M.envStatusText(d)]
    .concat(M.modeRows(v).map(r => r.status + r.reason))
  for (const s of shown) assert.ok(!/shut ?down/i.test(s), s)
  assert.strictEqual(M.selectionKind(v), "selected")
  assert.deepStrictEqual(M.cursorStops(M.modeRows(v), { canShutDown: M.offersShutdown(M.lockNotice(v)) }), ["mode|mshybrid", "mode|integrated", "env"])
  // After a success the same read offers the shutdown, and Switch stays.
  const after = view({ debug: d, outcome: null, staged: stagedRec("mshybrid") })
  assert.strictEqual(M.selectionKind(after), "staged")
  assert.deepStrictEqual(M.cursorStops(M.modeRows(after), { canShutDown: M.offersShutdown(M.lockNotice(after)) }),
    ["mode|mshybrid", "mode|integrated", "shutdown", "env"])
})

const BOOT = "bfa1d4ca-d977-4e70-82fe-09170e0bb41e"
const BOOT2 = "0b6c7e0e-1f43-4d2b-9a8e-3c5d6e7f8a9b"
const FLAG_OUT = { kind: "error", message: M.FIRMWARE_FLAG_TEXT, warning: "", offerShutdown: false, lock: true }

test("boot id: read with an argv, bounded; only a lowercase UUID counts", () => {
  assert.deepStrictEqual(M.bootIdArgv(), ["head", "-c", "64", "--", "/proc/sys/kernel/random/boot_id"])
  assert.strictEqual(M.parseBootId(BOOT + "\n"), BOOT)
  assert.strictEqual(M.parseBootId(BOOT), BOOT)
  for (const bad of ["", "\n", BOOT.toUpperCase() + "\n", BOOT + "\n\n", " " + BOOT + "\n", BOOT + "0\n", BOOT.replace(/-/g, "") + "\n",
    BOOT.slice(0, -1) + "g\n", BOOT + "\nx", null, undefined, 42])
    assert.strictEqual(M.parseBootId(bad), "", JSON.stringify(bad))
  assert.ok(M.isBootId(BOOT) && !M.isBootId("") && !M.isBootId(undefined))
})

test("flag memory: taken at the leftover-flag refusal only, with the boot id and the read's modes", () => {
  const clean = M.parseDebug(CAPTURE, "", 0)
  const staged = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  assert.deepStrictEqual(M.flagMemoryAtRefusal(FLAG_OUT, BOOT, clean), { bootId: BOOT, current: "discrete", target: "discrete" })
  const stagedOut = Object.assign({}, FLAG_OUT, { message: M.STAGED_REFUSED_TEXT })
  assert.strictEqual(M.flagMemoryAtRefusal(stagedOut, BOOT, staged), null, "the staged refusal is not the flag")
  assert.strictEqual(M.flagMemoryAtRefusal(FLAG_OUT, BOOT, staged), null, "a target that differs wins")
  const selectedOut = Object.assign({}, FLAG_OUT, { message: M.SELECTED_REFUSED_TEXT })
  assert.strictEqual(M.flagMemoryAtRefusal(selectedOut, BOOT, staged), null, "refused while selected: nothing remembered")
  assert.strictEqual(M.flagMemoryAtRefusal(Object.assign({}, FLAG_OUT, { lock: false }), BOOT, clean), null)
  assert.strictEqual(M.flagMemoryAtRefusal({ kind: "error", message: "x", warning: "", offerShutdown: false }, BOOT, clean), null)
  assert.strictEqual(M.flagMemoryAtRefusal(null, BOOT, clean), null)
  for (const bad of ["", "nope", undefined]) assert.strictEqual(M.flagMemoryAtRefusal(FLAG_OUT, bad, clean), null, "no boot id, nothing remembered")
  assert.strictEqual(M.flagMemoryAtRefusal(FLAG_OUT, BOOT, M.emptyDebug()), null, "no read, nothing remembered")
  assert.strictEqual(M.flagMemoryAtRefusal(FLAG_OUT, BOOT, null), null)
})

test("flag memory: kept while the boot and the read match it, dropped otherwise", () => {
  const clean = M.parseDebug(CAPTURE, "", 0)
  const rec = M.flagMemoryAtRefusal(FLAG_OUT, BOOT, clean)
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT, M.parseDebug(CAPTURE, "", 0)), rec, "the same read again: kept")
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT2, clean), null, "another boot (a full shutdown): dropped")
  assert.strictEqual(M.flagMemoryAfterRead(rec, "", clean), null, "a boot id that cannot be read: dropped")
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT, M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)), null,
    "the target changed: dropped")
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT, M.parseDebug(withFirmware({ current_mode: "integrated", selected_target_mode: "integrated" }), "", 0)), null,
    "the current mode changed: dropped")
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT, M.emptyDebug()), null, "the gate refused (no read kept): dropped")
  assert.strictEqual(M.flagMemoryAfterRead(rec, BOOT, M.parseDebug("{", "", 0)), null, "a failed read: dropped")
  assert.strictEqual(M.flagMemoryAfterRead(null, BOOT, clean), null)
  assert.strictEqual(M.flagMemoryAfterRead(undefined, BOOT, clean), null)
})

test("flag memory: while it holds: the flag line with Shut down now, no Switch button, no request", () => {
  const clean = M.parseDebug(CAPTURE, "", 0)
  const flag = M.flagMemoryAtRefusal(FLAG_OUT, BOOT, clean)
  const v = view({ flag: flag })
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: null, busy: false, flag: flag }), { kind: "flag", text: M.FIRMWARE_FLAG_TEXT, urgent: false },
    "a reopened panel still offers Shut down now")
  assert.deepStrictEqual(M.lockNotice({ debug: clean, outcome: FLAG_OUT, busy: false, flag: flag }), { kind: "flag", text: M.FIRMWARE_FLAG_TEXT, urgent: true },
    "urgent only right after the refusal")
  assert.strictEqual(M.shutdownMessage(M.lockNotice({ debug: clean, flag: flag }).kind), M.SHUTDOWN_FLAG_MESSAGE)
  const rows = M.modeRows(v)
  for (const r of rows) assert.deepStrictEqual([r.action, r.enabled, r.reason], ["", false, ""], r.mode)
  assert.strictEqual(rowOf(rows, "discrete").status, "Current mode.")
  assert.strictEqual(rowOf(rows, "mshybrid").status, "")
  assert.strictEqual(M.switchBlocker(v), M.FIRMWARE_FLAG_TEXT, "requestSwitch is refused")
  assert.deepStrictEqual(M.cursorStops(rows, { canShutDown: true }), ["shutdown", "env"])
  assert.ok(M.flagActive(v))
  // A target that differs still wins; a read that no longer matches lifts it.
  const staged = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  assert.deepStrictEqual(M.lockNotice({ debug: staged, staged: stagedRec("mshybrid"), outcome: null, busy: false, flag: flag }), { kind: "staged", text: M.STAGED_LOCK_TEXT, urgent: false })
  assert.strictEqual(M.flagActive(view({ debug: staged, flag: flag })), false)
  assert.strictEqual(rowOf(M.modeRows(view({ debug: staged, flag: flag })), "mshybrid").status, "Selected but not active.")
  const other = M.parseDebug(withFirmware({ current_mode: "integrated", selected_target_mode: "integrated" }), "", 0)
  assert.strictEqual(M.flagActive(view({ debug: other, flag: flag })), false)
  assert.strictEqual(rowOf(M.modeRows(view({ debug: other, flag: flag })), "discrete").action, "switch")
  assert.deepStrictEqual(M.lockNotice({ debug: M.emptyDebug(), outcome: null, flag: flag }), { kind: "", text: "", urgent: false })
  // Without a record nothing changes.
  assert.strictEqual(M.switchBlocker(view({ flag: null })), "")
  assert.strictEqual(rowOf(M.modeRows(view({ flag: null })), "mshybrid").action, "switch")
})

test("staged memory: set on a success only, with a boot id; dropped by another or unreadable boot id, never by a read", () => {
  const success = M.switchOutcome(fold(SUCCESS_RUN), 0, "mshybrid", "")
  const rec = M.stagedMemoryAtSuccess(success, BOOT, "mshybrid")
  assert.deepStrictEqual(rec, { bootId: BOOT, target: "mshybrid" })
  for (const kind of ["unchanged", "auth-cancelled", "not-authorized", "error"])
    assert.strictEqual(M.stagedMemoryAtSuccess({ kind: kind }, BOOT, "mshybrid"), null, kind)
  assert.strictEqual(M.stagedMemoryAtSuccess(null, BOOT, "mshybrid"), null)
  for (const bad of ["", "nope", undefined]) assert.strictEqual(M.stagedMemoryAtSuccess(success, bad, "mshybrid"), null, "no boot id, nothing remembered")
  assert.strictEqual(M.stagedMemoryAtSuccess(success, BOOT, ""), null)
  assert.strictEqual(M.stagedMemoryAfterBoot(rec, BOOT), rec)
  assert.strictEqual(M.stagedMemoryAfterBoot(rec, BOOT2), null, "another boot: dropped")
  assert.strictEqual(M.stagedMemoryAfterBoot(rec, ""), null, "a boot id that cannot be read: dropped")
  assert.strictEqual(M.stagedMemoryAfterBoot(null, BOOT), null)
  // The reads around a success: from before it (the old modes), none, then
  // the one that shows the target. Only the last makes the record count.
  const read = (over) => M.parseDebug(withFirmware(over), "", 0)
  const kindOf = (d) => M.selectionKind({ debug: d, staged: rec })
  assert.strictEqual(kindOf(read({})), "", "the old read, target equal to current")
  assert.strictEqual(kindOf(read({ selected_target_mode: "integrated" })), "selected", "the old read, another target")
  assert.strictEqual(kindOf(M.emptyDebug()), "")
  assert.strictEqual(kindOf(M.parseDebug("{", "", 0)), "", "a failed read")
  assert.strictEqual(kindOf(null), "")
  assert.strictEqual(kindOf(read({ selected_target_mode: "ms-hybrid" })), "staged")
  assert.strictEqual(M.stagedActive({ debug: read({ selected_target_mode: "ms-hybrid" }), staged: null }), false)
  assert.strictEqual(M.stagedActive(null), false)
})

test("staged memory: set in switchExited, dropped by the boot id only, and handed to all that shows it", () => {
  const state = qmlCode("MuxState.qml"), bar = qmlCode("BarWidget.qml")
  assert.strictEqual((state.match(/root\.stagedRecord = /g) || []).length, 2, "set at a success, decided again on a boot id")
  const exited = state.slice(state.indexOf("function switchExited()"))
  const exitBody = exited.slice(0, exited.indexOf("\n  }\n"))
  assert.ok(/root\.switchMode, root\.switchSelection\)/.test(exitBody))
  assert.ok(/var staged = Model\.stagedMemoryAtSuccess\(outcome, root\.bootId, root\.switchMode\)\s*if \(staged !== null\) root\.stagedRecord = staged/.test(exitBody))
  assert.ok(/onBootIdChanged: \{[^}]*root\.stagedRecord = Model\.stagedMemoryAfterBoot\(root\.stagedRecord, root\.bootId\)\s*\}/.test(state))
  assert.strictEqual((bar.match(/staged: MuxState\.stagedRecord/g) || []).length, 2, "the rows and the bar, and the line")
})

// What a refused gate leaves: the binary refused (by stat, by the mount
// table, before a switch, or a read ending after it) empties the debug read;
// unvalidated hardware never had one. Nothing of an earlier read shows.
test("refused gate: mode unknown and the reason; no mode, status, env status, badge or lock line from an earlier read", () => {
  const staged = M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0)
  const flag = M.flagMemoryAtRefusal(FLAG_OUT, BOOT, M.parseDebug(CAPTURE, "", 0))
  const reasons = {
    "stat": BIN + " is owned by raul, not root.",
    "mount": BIN + " is on a fuse.sshfs mount at /opt, which another account may control.",
    "switch": BIN + " is owned by raul, not root. Nothing was run.",
    "hardware": M.hardwareDecision({ vendor: "MSI", model: "x", board: "y", bios: "z" }).reason
  }
  for (const [why, reason] of Object.entries(reasons)) {
    // The record is dropped with the read (flagMemoryAfterRead), but even a
    // stale one or a lock outcome left from before changes nothing here.
    const st = { available: false, unavailableReason: reason, busy: false, ac: true, debug: M.emptyDebug(),
      flag: M.flagMemoryAfterRead(flag, BOOT, M.emptyDebug()) }
    assert.strictEqual(st.flag, null, why)
    assert.strictEqual(M.summary(st.debug, true), "GPU mode unknown", why)
    assert.strictEqual(M.summary(staged, true), "GPU mode unknown", why + ": blocked wins over any read")
    for (const r of M.modeRows(st)) {
      assert.deepStrictEqual([r.status, r.enabled, r.reason], ["", false, "Unavailable: see above."], why + " " + r.mode)
    }
    assert.strictEqual(M.envStatusText(st.debug), M.ENV_INERT_TEXT, why)
    assert.deepStrictEqual(M.barState(st), { icon: M.ICON.unknown, dimmed: true, badge: false }, why)
    assert.strictEqual(M.tooltipText(st), "MSI GPU MUX: mode unknown\n" + reason, why)
    assert.strictEqual(M.switchBlocker(st), reason, why)
    for (const outcome of [null, FLAG_OUT, { kind: "error", message: reason, warning: "", offerShutdown: false }])
      assert.deepStrictEqual(M.lockNotice(Object.assign({}, st, { outcome: outcome, flag: flag })), { kind: "", text: "", urgent: false },
        why + " " + JSON.stringify(outcome && outcome.message))
    assert.deepStrictEqual(M.cursorStops(M.modeRows(st), { canShutDown: M.offersShutdown(M.lockNotice(st)) }), ["env"], why)
  }
})

test("wording: shut down, never an instruction to reboot", () => {
  const strings = [...source.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1])
  for (const s of strings) {
    assert.ok(!/\b(reboot now|please reboot|reboot to|restart to|restart now)\b/i.test(s), s)
  }
  // Nothing shown, and nothing in the README, says a reboot does not apply a
  // switch: on one laptop it did.
  const denied = /\breboot(ing)? (is not|isn't|does not|doesn't|will not|won't|never|cannot|can't|alone)|not (just )?a reboot|(no|without a) reboot/i
  for (const s of ["a reboot is not enough", "A reboot does not apply it", "(not a reboot)"]) assert.ok(denied.test(s), s)
  for (const f of ["Model.js", "MuxState.qml", "BarWidget.qml", "manifest.json", "README.md"]) {
    const m = denied.exec(read(f).replace(/\s+/g, " "))
    assert.strictEqual(m, null, f + ": " + (m && m[0]))
  }
  assert.ok(!/reboot/i.test(read("BarWidget.qml").replace(/\/\/.*$/gm, "")))
})

// ---------------------------------------------------------------- cursor

test("cursor: stops in screen order, disabled buttons skipped", () => {
  const rows = M.modeRows(view())
  assert.deepStrictEqual(M.cursorStops(rows, {}), ["mode|mshybrid", "mode|integrated", "env"])
  assert.deepStrictEqual(M.cursorStops(rows, { canSetUp: true }), ["setup", "mode|mshybrid", "mode|integrated", "env"])
  assert.deepStrictEqual(M.cursorStops(M.modeRows(view({ ac: false })), { canSetUp: true }), ["setup", "env"], "the env dropdown needs no AC")
  const pending = M.modeRows(view({ debug: M.parseDebug(withFirmware({ selected_target_mode: "ms-hybrid" }), "", 0) }))
  assert.deepStrictEqual(M.cursorStops(pending, {}), ["mode|mshybrid", "mode|integrated", "env"], "the selected mode is a stop too")
  const flagged = M.modeRows(view({ flag: { bootId: BOOT, current: "discrete", target: "discrete" } }))
  assert.deepStrictEqual(M.cursorStops(flagged, { canSetUp: true }), ["setup", "env"], "no mode stop with the leftover flag; setup and env stay")
  assert.deepStrictEqual(M.cursorStops(null, null), ["env"], "the env dropdown is a stop in every mode")
  // Shut down now on the lock line sits between the modes and the dropdown.
  assert.deepStrictEqual(M.cursorStops(pending, { canSetUp: true, canShutDown: true }), ["setup", "mode|mshybrid", "mode|integrated", "shutdown", "env"])
  assert.deepStrictEqual(M.cursorStops(rows, { canShutDown: true }), ["mode|mshybrid", "mode|integrated", "shutdown", "env"],
    "a leftover-flag refusal with no record kept (no boot id): Switch buttons and Shut down now")
  assert.deepStrictEqual(M.cursorStops(flagged, { canShutDown: "yes" }), ["env"])
})

test("cursor: stepping, falling back, and the action under it", () => {
  const stops = ["setup", "mode|mshybrid", "env"]
  assert.strictEqual(M.stepCursor(stops, "setup", 0, 1), "mode|mshybrid")
  assert.strictEqual(M.stepCursor(stops, "mode|mshybrid", 0, 1), "env")
  assert.strictEqual(M.stepCursor(stops, "env", 0, 1), "env", "stops at the end")
  assert.strictEqual(M.stepCursor(stops, "setup", 0, -1), "setup")
  assert.strictEqual(M.stepCursor(stops, "setup", 1, 0), "mode|mshybrid", "Left/Right step too")
  assert.strictEqual(M.stepCursor(stops, "gone", 0, 1), "setup")
  assert.strictEqual(M.stepCursor([], "setup", 0, 1), "")
  assert.strictEqual(M.cursorKeyIn(stops, "env"), "env")
  assert.strictEqual(M.cursorKeyIn(stops, "mode|discrete"), "setup", "a stop that went away falls back to the first")
  assert.strictEqual(M.cursorKeyIn([], "env"), "")
  assert.deepStrictEqual(M.cursorAction("mode|integrated"), { kind: "mode", arg: "integrated" })
  assert.deepStrictEqual(M.cursorAction("setup"), { kind: "setup", arg: "" })
  assert.deepStrictEqual(M.cursorAction("env"), { kind: "env", arg: "" })
  assert.deepStrictEqual(M.cursorAction("shutdown"), { kind: "shutdown", arg: "" })
  for (const bad of ["mode|bogus", "", null, "switch|x"]) assert.deepStrictEqual(M.cursorAction(bad), { kind: "", arg: "" })
})

// ------------------------------------------------------------- the env file

test("env file: the one path, under ~/.config/uwsm/env.d", () => {
  assert.strictEqual(M.envFilePath("/home/u"), "/home/u/.config/uwsm/env.d/90-msi-mux-gpu")
  assert.deepStrictEqual(M.envReadArgv("/home/u"), ["timeout", "-k", "1", "3", "sh", "-c", M.ENV_READ_SCRIPT, "msi-mux-env-read",
    "/home/u/.config/uwsm/env.d/90-msi-mux-gpu"])
  assert.deepStrictEqual(M.envWriteArgv("/home/u", "rtx"), ["timeout", "-k", "1", "3", "sh", "-c", M.ENV_WRITE_SCRIPT,
    "msi-mux-env-write", "/home/u/.config/uwsm/env.d", "/home/u/.config/uwsm/env.d/90-msi-mux-gpu", M.envFileText("rtx")])
  assert.deepStrictEqual(M.envWriteArgv("/home/u", "auto"), [])
  assert.ok(/head -c 65537 -- "\$1"/.test(M.ENV_READ_SCRIPT), "the read is bounded")
  assert.deepStrictEqual(M.envRemoveArgv("/home/u"), ["timeout", "-k", "1", "3", "sh", "-c", M.ENV_REMOVE_SCRIPT,
    "msi-mux-env-remove", "/home/u/.config/uwsm/env.d"])
  // The removal: the same private-folder check as the write, both folders
  // before the rm; a missing one is nothing to remove (never created).
  const r = M.ENV_REMOVE_SCRIPT
  const head = "trap '' TERM\n" + M.ENV_PRIVATE_DIR.join("\n") + "\n"
  assert.ok(r.startsWith(head) && M.ENV_WRITE_SCRIPT.startsWith(head), "TERM ignored first, then one private_dir for both")
  assert.ok(r.includes('u=${1%/*}\nif [ ! -e "$u" ] && [ ! -L "$u" ]; then exit 0; fi\nprivate_dir "$u" 10\n'
    + 'if [ ! -e "$1" ] && [ ! -L "$1" ]; then exit 0; fi\nprivate_dir "$1" 20\n'
    + 'rm -f -- "$1/90-msi-mux-gpu" "$1/.90-msi-mux-gpu.tmp" "$1/90-msi-mux-gpu.new" || exit 1\nexit 0'))
  assert.ok(r.indexOf('private_dir "$1" 20') < r.indexOf("rm -f"))
  assert.ok(!/mkdir|mktemp|mv |>/.test(r.replace(/2>\/dev\/null/g, "")), "the removal creates and writes nothing")
  assert.ok(!/rm -[a-z]*r|-r\b|-R\b/.test(r), "nothing recursive")
  // Staged in a private mktemp -d folder with a random dot-prefixed name,
  // written there under set -C (O_EXCL), never at a fixed name.
  const w = M.ENV_WRITE_SCRIPT
  assert.ok(w.includes('s=$(mktemp -d -- "$1/.90-msi-mux-gpu.XXXXXX") || exit 1\nt=$s/90-msi-mux-gpu\n'),
    "the staging folder is dot-prefixed, random, in env.d")
  assert.ok(w.includes(`( set -C && umask 022 && printf '%s' "$3" >"$t" ) || { rm -f -- "$t"; rmdir -- "$s"; exit 1; }`),
    "written with O_EXCL, mode 0644 whatever the umask; cleaned up on failure")
  assert.ok(w.includes('mv -fT -- "$t" "$2" || { rm -f -- "$t"; rmdir -- "$s"; exit 1; }'), "never moved into a directory; cleaned up on failure")
  assert.strictEqual((w.match(/>"\$/g) || []).length, 1, "one write, to the staged file")
  // Both folders are checked before anything is removed or written.
  assert.ok(w.indexOf('private_dir "$u" 10') !== -1 && w.indexOf('private_dir "$u" 10') < w.indexOf('private_dir "$1" 20'))
  assert.ok(w.indexOf('private_dir "$1" 20') < w.indexOf("rm -f"))
  assert.ok(w.indexOf('private_dir "$1" 20') < w.indexOf("mktemp"))
  assert.ok(w.includes('( umask 022 && mkdir -p -- "$u" )') && w.includes('( umask 022 && mkdir -- "$1" )'), "created with a fixed umask")
  // The earlier builds' fixed temporary names are removed by a write too:
  // rm -f, never recursive, and its failure (a directory there) does not stop it.
  assert.ok(w.includes('rm -f -- "$1/90-msi-mux-gpu.new" "$1/.90-msi-mux-gpu.tmp" 2>/dev/null\n'))
  assert.ok(!/rm -[a-z]*r|-r\b|-R\b/.test(w), "nothing recursive")
  for (const bad of ["", "relative", "/home/../x", "/home/u\n", null]) {
    assert.strictEqual(M.envFilePath(bad), "")
    assert.deepStrictEqual(M.envRemoveArgv(bad), [])
    assert.deepStrictEqual(M.envReadArgv(bad), [])
    assert.deepStrictEqual(M.envWriteArgv(bad, "intel"), [])
  }
})

test("env file: a refused write says which folder and how to fix it; other failures are generic", () => {
  const f = "/home/u/.config/uwsm/env.d/90-msi-mux-gpu"
  assert.strictEqual(M.ENV_REFUSED_UWSM, 10)
  assert.strictEqual(M.ENV_REFUSED_ENVD, 20)
  const cases = [
    [11, "Not written: ~/.config/uwsm is a symbolic link. The plugin writes only into a real folder you own; replace the link with a folder, then pick again."],
    [12, "Not written: ~/.config/uwsm is not a folder. Move it out of the way, then pick again."],
    [13, "Not written: ~/.config/uwsm is not owned by you. Run sudo chown $USER ~/.config/uwsm and check that every file in it is yours (uwsm sources them at login), then pick again."],
    [14, "Not written: ~/.config/uwsm is writable by other users. Run chmod go-w ~/.config/uwsm and check that every file in it is yours (uwsm sources them at login), then pick again."],
    [21, "Not written: ~/.config/uwsm/env.d is a symbolic link. The plugin writes only into a real folder you own; replace the link with a folder, then pick again."],
    [22, "Not written: ~/.config/uwsm/env.d is not a folder. Move it out of the way, then pick again."],
    [23, "Not written: ~/.config/uwsm/env.d is not owned by you. Run sudo chown $USER ~/.config/uwsm/env.d and check that every file in it is yours (uwsm sources them at login), then pick again."],
    [24, "Not written: ~/.config/uwsm/env.d is writable by other users. Run chmod go-w ~/.config/uwsm/env.d and check that every file in it is yours (uwsm sources them at login), then pick again."]
  ]
  for (const [code, text] of cases) {
    assert.strictEqual(M.envWriteErrorText(f, code, 0), text, String(code))
    // The removal (Auto) refuses with the same codes, worded for a removal.
    const removed = text.replace("Not written: ", "Not removed: ").replace("writes only into", "removes only from")
    assert.ok(removed.startsWith("Not removed: "))
    assert.strictEqual(M.envRemoveErrorText(f, code, 0), removed, "remove " + code)
    assert.strictEqual(M.envRemoveErrorText(f, code, 1), "Could not remove " + f + ".", "remove crash " + code)
    assert.ok(text.length < 200 && !/[<>&]/.test(text), "short, plain text")
    // A shell killed by a signal: Qt reports the signal number as the exit
    // code (SIGSEGV 11, SIGXCPU 24 ...) with a crash status; never a refusal.
    assert.strictEqual(M.envWriteErrorText(f, code, 1), "Could not write " + f + ".", "crash " + code)
    assert.strictEqual(M.envWriteErrorText(f, code), "Could not write " + f + ".", "no status " + code)
    assert.strictEqual(M.envWriteErrorText(f, code, NaN), "Could not write " + f + ".", "NaN status " + code)
  }
  for (const code of [1, 2, 10, 15, 20, 25, 126, 127, -1, undefined, null, "x"])
    assert.strictEqual(M.envWriteErrorText(f, code, 0), "Could not write " + f + ".", String(code))
  for (const code of [1, 2, 10, 15, 20, 25, 126, 127, -1, undefined, null, "x"])
    assert.strictEqual(M.envRemoveErrorText(f, code, 0), "Could not remove " + f + ".", "remove " + String(code))
  // Every other failure in the removal exits 1 too.
  const rexits = (M.ENV_REMOVE_SCRIPT.match(/\bexit [^;\n}]*/g) || []).filter(e => !/^exit \$\(\(\$2 \+ [1-4]\)\)$/.test(e))
  assert.ok(rexits.every(e => e === "exit 1" || e === "exit 0"), rexits.join(", "))
  // Every other failure in the script exits 1: the only exits are the
  // refusals, "exit 1" and the final "exit 0".
  const exits = (M.ENV_WRITE_SCRIPT.match(/\bexit [^;\n}]*/g) || []).filter(e => !/^exit \$\(\(\$2 \+ [1-4]\)\)$/.test(e))
  assert.ok(exits.length > 0 && exits.every(e => e === "exit 1" || e === "exit 0"), exits.join(", "))
  assert.strictEqual((M.ENV_WRITE_SCRIPT.match(/exit 0/g) || []).length, 1)
  assert.ok(M.ENV_WRITE_SCRIPT.endsWith("\nexit 0"), "exit 0 only at the end")
  // The script's own refusal codes are exactly these.
  const w = M.ENV_WRITE_SCRIPT
  assert.ok(w.includes('  if [ -L "$1" ]; then exit $(($2 + 1)); fi\n  if [ ! -d "$1" ]; then exit $(($2 + 2)); fi\n  if [ ! -O "$1" ]; then exit $(($2 + 3)); fi\n'))
  assert.ok(w.includes('  w=$(find "$1" -maxdepth 0 -perm /022 -print) || exit 1\n  if [ -n "$w" ]; then exit $(($2 + 4)); fi\n'))
  const state = qmlCode("MuxState.qml")
  assert.ok(/root\.envError = envProc\.value === "auto" \? Model\.envRemoveErrorText\(root\.envFilePath, exitCode, Number\(exitStatus\)\)\s*: Model\.envWriteErrorText\(root\.envFilePath, exitCode, Number\(exitStatus\)\)/.test(state))
})

test("env file: a write or removal is bounded like the gate; a stopped one never claims the old choice holds", () => {
  const f = "/home/u/.config/uwsm/env.d/90-msi-mux-gpu"
  // timeout -k: TERM after ENV_RUN_S, KILL a second later, to the group;
  // both scripts ignore TERM, so the group lasts until the KILL.
  assert.deepStrictEqual(M.ENV_TIMEOUT_ARGV, ["timeout", "-k", String(M.ENV_KILL_AFTER_S), String(M.ENV_RUN_S)])
  assert.deepStrictEqual([M.ENV_RUN_S, M.ENV_KILL_AFTER_S, M.ENV_TIMEOUT_MS], [3, 1, 5000])
  assert.ok((M.ENV_RUN_S + M.ENV_KILL_AFTER_S) * 1000 < M.ENV_TIMEOUT_MS, "the timeout ends a run before the backstop")
  for (const argv of [M.envWriteArgv("/home/u", "intel"), M.envRemoveArgv("/home/u"), M.envReadArgv("/home/u")]) {
    assert.deepStrictEqual(argv.slice(0, 6), M.ENV_TIMEOUT_ARGV.concat(["sh", "-c"]))
    assert.ok(argv[6].startsWith("trap '' TERM\n"))
  }
  // Its exits: the KILL (a crash with signal 9) or 124; nothing else.
  assert.strictEqual(M.envRunTimedOut(9, 1), true)
  assert.strictEqual(M.envRunTimedOut(124, 0), true)
  for (const [c, st] of [[0, 0], [1, 0], [21, 0], [125, 0], [126, 0], [127, 0], [15, 1], [11, 1], [124, 1], [9, 0], [-1, -1]])
    assert.strictEqual(M.envRunTimedOut(c, st), false, c + "/" + st)
  // The rename may have happened: the text says so and points at the read back.
  const w = M.envTimeoutText(f, false)
  assert.strictEqual(w, "Writing " + f + " did not finish within 3 s and was stopped. The file may or may not have been replaced;"
    + " the dropdown shows it as read back. A hidden staging folder may be left in env.d (see the README).")
  const r = M.envTimeoutText(f, true)
  assert.strictEqual(r, "Removing " + f + " did not finish within 3 s and was stopped. The file may or may not be gone;"
    + " the dropdown shows it as read back.")
  const stuck = [M.envStuckText(f, false), M.envStuckText(f, true)]
  assert.deepStrictEqual(stuck, ["Writing " + f + " did not finish within 5 s and could not be stopped; it may still change the file."
    + " Pick again once it has ended.", "Removing " + f + " did not finish within 5 s and could not be stopped; it may still change"
    + " the file. Pick again once it has ended."])
  for (const t of [w, r].concat(stuck, [M.ENV_ENDING_TEXT])) {
    assert.ok(!/still holds|unchanged|kept|was not (written|removed)|Nothing was (written|removed)/i.test(t), "never claims the old file: " + t)
    assert.ok(t.length < 300 && !/[<>&]/.test(t), "short, plain text")
  }
  assert.strictEqual(M.ENV_ENDING_TEXT, "The previous change of the env file is still ending. Nothing was changed; pick again in a moment.")
  // A timeout is not worded as a refusal or a generic failure.
  assert.strictEqual(M.envWriteErrorText(f, 124, 0), "Could not write " + f + ".", "the generic text stays for a bare 124")
})

test("env file: a read past its timeout or not started shows no choice and says the file could not be read", () => {
  const f = "/home/u/.config/uwsm/env.d/90-msi-mux-gpu"
  const unread = f + " could not be read within 3 s, so what it holds is unknown and the dropdown shows no choice."
    + " Pick again once your home folder answers."
  assert.strictEqual(M.envUnreadText(f, false), unread)
  assert.strictEqual(M.envUnreadText(f, true), unread + " A hidden staging folder may be left in env.d (see the README).")
  assert.ok(M.envTimeoutText(f, false).endsWith(" " + M.ENV_STAGING_NOTE))
  assert.strictEqual(M.ENV_UNREAD, "unread")
  assert.ok(!M.isEnvChoice(M.ENV_UNREAD), "never a pick")
  const ok = "file\n" + M.envFileText("rtx")
  const notStarted = f + " could not be read: the read could not be started, so what it holds is unknown and the dropdown"
    + " shows no choice. Check that timeout and sh are installed."
  assert.strictEqual(M.envReadStartFailedText(f, false), notStarted)
  assert.strictEqual(M.envReadStartFailedText(f, true), notStarted + " " + M.ENV_STAGING_NOTE)
  // Timed out (124, or the KILL): unread; not started, or timeout could not
  // run sh: its own wording. Its partial output is never parsed. A text the
  // failure makes stale is replaced, the staging note kept.
  const cases = [[true, 124, 0, unread], [true, 9, 1, unread], [false, -1, -1, notStarted], [true, 126, 0, notStarted],
    [true, 127, 0, notStarted]]
  for (const [started, c, st, text] of cases) {
    const staged = text + " " + M.ENV_STAGING_NOTE
    const out = (e, changing) => M.envReadOutcome(e, f, started, c, st, ok, changing)
    for (const e of ["", undefined, unread, notStarted, M.envTimeoutText(f, true), M.ENV_ENDED_TEXT])
      assert.deepStrictEqual(out(e, false), { choice: "unread", error: text }, c + "/" + st + " " + e)
    for (const e of [M.envTimeoutText(f, false), M.envUnreadText(f, true), M.envReadStartFailedText(f, true)])
      assert.deepStrictEqual(out(e, false), { choice: "unread", error: staged }, "keeps the staging note")
    // A stuck change's texts give way once it has ended, never while it
    // still runs: it may still change the file.
    for (const e of [M.envStuckText(f, false), M.envStuckText(f, true), M.ENV_ENDING_TEXT]) {
      assert.deepStrictEqual(out(e, false), { choice: "unread", error: text }, "ended: " + e)
      assert.deepStrictEqual(out(e, true), { choice: "unread", error: e }, "still running: " + e)
    }
    // Any other text says why and stays: a change that could not be
    // started is never reworded as a read that timed out.
    for (const e of [M.envStartFailedText(f, false), M.envStartFailedText(f, true), "Could not write " + f + "."])
      for (const changing of [false, true])
        assert.deepStrictEqual(out(e, changing), { choice: "unread", error: e }, "kept: " + e)
  }
  // The backstop's outcome is the timeout's.
  for (const e of ["", M.envTimeoutText(f, false), M.envStuckText(f, false), M.envStartFailedText(f, false)])
    for (const changing of [false, true])
      assert.deepStrictEqual(M.envReadLostOutcome(e, f, changing), M.envReadOutcome(e, f, true, 124, 0, ok, changing), e)
  assert.deepStrictEqual(M.envReadLostOutcome(null, f, false), { choice: "unread", error: unread })
  // A read that ends otherwise is parsed; a crash (126 or 127 with a crash
  // status) is not a start failure.
  assert.deepStrictEqual(M.envReadOutcome("", f, true, 0, 0, ok), { choice: "rtx", error: "" })
  assert.deepStrictEqual(M.envReadOutcome("", f, true, 0, 0, "absent\n"), { choice: "auto", error: "" })
  assert.deepStrictEqual(M.envReadOutcome("", f, true, 1, 0, "file\n"), { choice: "modified", error: "" })
  assert.deepStrictEqual(M.envReadOutcome("", f, true, 127, 1, ok), { choice: "rtx", error: "" })
  // It clears only its own text; any other stays.
  assert.deepStrictEqual(M.envReadOutcome(unread, f, true, 0, 0, ok), { choice: "rtx", error: "" })
  assert.deepStrictEqual(M.envReadOutcome(M.envUnreadText(f, true), f, true, 0, 0, ok), { choice: "rtx", error: "" })
  for (const t of [notStarted, M.envReadStartFailedText(f, true)])
    assert.deepStrictEqual(M.envReadOutcome(t, f, true, 0, 0, ok), { choice: "rtx", error: "" })
  for (const keep of [M.envTimeoutText(f, false), M.envStuckText(f, true), M.ENV_ENDING_TEXT, "Could not write " + f + "."])
    assert.deepStrictEqual(M.envReadOutcome(keep, f, true, 0, 0, ok), { choice: "rtx", error: keep })
  assert.deepStrictEqual(M.envReadOutcome(undefined, f, true, 0, 0, ok), { choice: "rtx", error: "" })
  for (const t of [unread, M.envUnreadText(f, true), notStarted, M.envReadStartFailedText(f, true)]) {
    assert.ok(!/still holds|unchanged|kept|was not (written|removed)|Nothing was/i.test(t), "never claims the old file: " + t)
    assert.ok(t.length < 300 && !/[<>&]/.test(t), "short, plain text")
  }
  // The read script ignores TERM, as the write's, so the KILL ends it.
  assert.ok(M.ENV_READ_SCRIPT.startsWith("trap '' TERM\n"))
})

test("env file: a late end replaces only its own texts; a change that could not start says so", () => {
  const f = "/home/u/.config/uwsm/env.d/90-msi-mux-gpu"
  assert.strictEqual(M.ENV_ENDED_TEXT, "The earlier change has ended; the dropdown shows the file as read back.")
  for (const t of [M.ENV_ENDING_TEXT, M.envStuckText(f, false), M.envStuckText(f, true)])
    assert.strictEqual(M.envLateEndError(t, f), M.ENV_ENDED_TEXT, t)
  for (const t of ["", M.envTimeoutText(f, false), M.envUnreadText(f, false), "Could not write " + f + ".",
    M.envStuckText("/other/path", false), M.ENV_ENDED_TEXT])
    assert.strictEqual(M.envLateEndError(t, f), t, "a newer text stays: " + t)
  assert.strictEqual(M.envLateEndError(null, f), "")
  assert.strictEqual(M.envStartFailedText(f, false), "Writing " + f + " could not be started. Nothing was changed.")
  assert.strictEqual(M.envStartFailedText(f, true), "Removing " + f + " could not be started. Nothing was changed.")
  // 126 and 127 from a normal exit are a start failure, never a refusal code.
  assert.ok(M.gateRunNotStarted(126, 0) && M.gateRunNotStarted(127, 0))
  for (const c of [126, 127]) assert.strictEqual(M.envWriteErrorText(f, c, 0), "Could not write " + f + ".")
})

test("env file: the read is taken once both its output and its exit are in, one at a time", () => {
  const state = qmlCode("MuxState.qml")
  const re = state.slice(state.indexOf("function rereadEnv("))
  const reBody = re.slice(0, re.indexOf("\n  }\n"))
  assert.ok(/if \(envReadProc\.reading \|\| envReadProc\.lost\) \{ envReadProc\.again = true; return \}\s*envReadProc\.reading = true\s*envReadProc\.run = \+\+root\.envReadRuns\s*envReadProc\.out = ""\s*envReadProc\.outDone = false\s*envReadProc\.started = false\s*envReadProc\.exited = false/.test(reBody))
  assert.ok(/envReadWatchdog\.restart\(\)\s*envReadProc\.running = true$/.test(reBody), "the backstop starts with the read")
  const ended = state.slice(state.indexOf("function envReadEnded("))
  const eBody = ended.slice(0, ended.indexOf("\n  }\n"))
  // The end of a read the backstop stopped waiting for is never parsed:
  // it only lets a read asked for meanwhile run.
  assert.ok(/^function envReadEnded\(\) \{\s*if \(!envReadProc\.exited \|\| \(envReadProc\.started && !envReadProc\.outDone\)\) return\s*if \(envReadProc\.lost\) \{\s*envReadProc\.lost = false\s*if \(envReadProc\.again\) \{\s*envReadProc\.again = false\s*Qt\.callLater\(root\.rereadEnv\)\s*\}\s*return\s*\}\s*if \(!envReadProc\.reading \|\| envReadProc\.run !== root\.envReadRuns\) return\s*envReadProc\.reading = false\s*envReadWatchdog\.stop\(\)\s*if \(envReadProc\.again\) \{\s*envReadProc\.again = false\s*Qt\.callLater\(root\.rereadEnv\)\s*return\s*\}\s*if \(root\.envBusy\) return/.test(eBody))
  // The read's backstop: at ENV_TIMEOUT_MS a read not yet ended is dropped
  // (its number first), `reading` released, and shown as not read.
  const rw = state.slice(state.indexOf("Timer {\n    id: envReadWatchdog")).replace(/^ {2}/gm, "")
  assert.ok(/^Timer \{\s*id: envReadWatchdog\s*interval: Model\.ENV_TIMEOUT_MS\s*repeat: false\s*onTriggered: \{\s*if \(!envReadProc\.reading \|\| envReadProc\.run !== root\.envReadRuns\) return\s*root\.envReadRuns\+\+\s*envReadProc\.reading = false\s*envReadProc\.lost = true\s*envReadProc\.running = false\s*if \(root\.envBusy\) return\s*var r = Model\.envReadLostOutcome\(root\.envError, root\.envFilePath, envProc\.running\)\s*root\.envError = r\.error\s*root\.envChoice = r\.choice\s*root\.envRead\(\)\s*\}/.test(rw))
  assert.ok(/property int envReadRuns: 0/.test(state))
  const proc = state.slice(state.indexOf("id: envReadProc"))
  assert.ok(/onStarted: envReadProc\.started = true/.test(proc))
  assert.ok(/onRunningChanged: \{\s*if \(envReadProc\.running\) return\s*envReadProc\.exited = true\s*root\.envReadEnded\(\)\s*\}/.test(proc))
  // No read without a bound, and the header no longer exempts it.
  assert.ok(!/Nor has envReadProc/.test(read("MuxState.qml")))
  // An unread file shows no choice in the dropdown.
  assert.ok(/envDropdown\.value = c === "modified" \|\| c === Model\.ENV_UNREAD \? "" : c/.test(qmlCode("BarWidget.qml")))
})

test("env choice: a change past its timeout releases the dropdown, its late end is ignored, a pick meanwhile is refused", () => {
  const state = qmlCode("MuxState.qml")
  const start = state.slice(state.indexOf("function startEnv("))
  const sBody = start.slice(0, start.indexOf("\n  }\n"))
  assert.ok(/envProc\.run = \+\+root\.envRuns\s*envProc\.timedOut = false\s*envProc\.started = false\s*envProc\.exitCode = -1\s*envProc\.exitStatus = -1\s*envProc\.command = argv\s*envWatchdog\.restart\(\)\s*envProc\.running = true/.test(sBody),
    "each change numbered, armed before it starts")
  // The backstop: no longer waited for, its number dropped first.
  const ew = state.slice(state.lastIndexOf("Timer {", state.indexOf("id: envWatchdog")))
  assert.ok(/^Timer \{\s*id: envWatchdog\s*interval: Model\.ENV_TIMEOUT_MS\s*repeat: false\s*onTriggered: \{\s*if \(!root\.envBusy \|\| envProc\.run !== root\.envRuns \|\| !envProc\.running\) return\s*root\.envRuns\+\+\s*root\.envError = Model\.envStuckText\(root\.envFilePath, envProc\.value === "auto"\)\s*root\.envBusy = false\s*root\.envQueued = ""\s*envProc\.running = false\s*root\.rereadEnv\(\)\s*\}/.test(ew))
  // An end is taken only for the newest run; a late one only reads the file again.
  const done = state.slice(state.indexOf("function envDone(run)"))
  const dBody = done.slice(0, done.indexOf("\n  }\n"))
  assert.ok(/^function envDone\(run\) \{\s*if \(run !== root\.envRuns\) \{\s*root\.envError = Model\.envLateEndError\(root\.envError, root\.envFilePath\)\s*root\.rereadEnv\(\)\s*return\s*\}\s*envWatchdog\.stop\(\)/.test(dBody))
  assert.ok(/var next = envProc\.timedOut \|\| unstarted \? "" : root\.envQueued/.test(dBody), "a timed-out or unstarted change drops the queued choice")
  // A change that could not be started (no started signal, or timeout could
  // not run sh) says so, as the gate's (gateRunNotStarted).
  assert.ok(/var unstarted = !envProc\.started \|\| Model\.gateRunNotStarted\(envProc\.exitCode, envProc\.exitStatus\)\s*if \(unstarted\) root\.envError = Model\.envStartFailedText\(root\.envFilePath, done === "auto"\)/.test(dBody))
  const proc = state.slice(state.indexOf("id: envProc"))
  assert.ok(/onStarted: envProc\.started = true/.test(proc))
  assert.ok(/onExited: function\(exitCode, exitStatus\) \{\s*if \(envProc\.run !== root\.envRuns\) return\s*envProc\.exitCode = exitCode\s*envProc\.exitStatus = exitStatus\s*if \(Model\.gateRunNotStarted\(exitCode, Number\(exitStatus\)\)\) return\s*if \(Model\.envRunTimedOut\(exitCode, Number\(exitStatus\)\)\) \{\s*envProc\.timedOut = true\s*root\.envError = Model\.envTimeoutText\(root\.envFilePath, envProc\.value === "auto"\)/.test(proc))
  assert.ok(/onRunningChanged: \{\s*if \(envProc\.running\) return\s*var run = envProc\.run\s*Qt\.callLater\(function\(\) \{ root\.envDone\(run\) \}\)\s*\}/.test(proc))
  // A pick while an abandoned change still runs: refused, the file read back.
  const set = state.slice(state.indexOf("function setEnvChoice("))
  const setBody = set.slice(0, set.indexOf("\n  }\n"))
  assert.ok(/if \(envProc\.running\) \{\s*root\.envError = Model\.ENV_ENDING_TEXT\s*root\.rereadEnv\(\)\s*return\s*\}/.test(setBody))
  assert.ok(setBody.indexOf("if (root.envBusy)") < setBody.indexOf("if (envProc.running)"), "a queued pick still waits for a change in flight")
})

test("env file: the README's RTX block is envFileText(\"rtx\") byte for byte", () => {
  const readme = read("README.md")
  const section = readme.indexOf("## What this does to your Hyprland config")
  assert.ok(section > 0, "README section missing")
  const rest = readme.slice(section)
  const m = /For the \*\*RTX\*\* choice the file is exactly:\n\n```sh\n([\s\S]*?)\n```\n/.exec(rest)
  assert.ok(m, "fenced sh block missing")
  assert.strictEqual(m[1] + "\n", M.envFileText("rtx"))
  assert.ok(rest.includes("~/.config/uwsm/env.d/90-msi-mux-gpu"))
  assert.ok(rest.includes("rm ~/.config/uwsm/env.d/90-msi-mux-gpu"))
})

test("env file: the generator's rules", () => {
  for (const base of ["intel", "rtx"]) {
    const t = M.envFileText(base)
    assert.ok(t.startsWith("# Written by the MSI GPU MUX Omarchy plugin (io.github.rsd.msi-mux).\n# msi-mux-base: " + base + "\n"))
    assert.ok(/pick Auto in the plugin, or delete this file/.test(t))
    assert.ok(t.endsWith("\n") && !t.endsWith("\n\n"))
    assert.ok(!/(^|\W)(exit|return)(\W|$)/m.test(t.replace(/^#.*$/gm, "")))
    assert.ok(!/set -e|^\s*(echo|printf)/m.test(t))
    assert.ok(t.includes("/sys/class/drm/card*") && t.includes("*-*) continue"))
    assert.ok(t.includes("0x8086") && t.includes("0x10de") && t.includes("/dev/dri/"))
    assert.ok(t.includes("2>/dev/null"))
    // Every variable it sets is prefixed and unset at the end.
    const vars = [...new Set([...t.matchAll(/\b(msi_mux_\w+)=|\bfor (msi_mux_\w+) in\b/g)].map(x => x[1] || x[2]))].sort()
    const unset = /^unset (.*)$/m.exec(t)[1].split(" ").sort()
    assert.deepStrictEqual(vars, unset)
    assert.deepStrictEqual([...t.matchAll(/^\s*([A-Za-z_]\w*)=/gm)].map(x => x[1]).filter(v => !v.startsWith("msi_mux_")), [])
    assert.ok(/^unset /m.test(t.trim().split("\n").pop()), "unset is the last command")
  }
  assert.ok(M.envFileText("intel").includes("export AQ_DRM_DEVICES=\"$msi_mux_intel:$msi_mux_nvidia\""))
  assert.ok(M.envFileText("rtx").includes("export AQ_DRM_DEVICES=\"$msi_mux_nvidia:$msi_mux_intel\""))
  for (const bad of ["auto", "", "nvidia", "RTX", null]) assert.strictEqual(M.envFileText(bad), "")
})

test("env file: the dropdown's value comes from the file", () => {
  assert.strictEqual(M.parseEnvRead("absent\n"), "auto")
  assert.strictEqual(M.parseEnvRead("file\n" + M.envFileText("intel")), "intel")
  assert.strictEqual(M.parseEnvRead("file\n" + M.envFileText("rtx")), "rtx")
  assert.strictEqual(M.parseEnvRead("other\n"), "modified")
  assert.strictEqual(M.parseEnvRead(""), "modified")
  assert.strictEqual(M.parseEnvRead("file\n" + "x".repeat(65537)), "modified")
  assert.strictEqual(M.envChoiceFromFile(null), "auto")
  assert.strictEqual(M.envChoiceFromFile(undefined), "auto")
  assert.strictEqual(M.envChoiceFromFile(M.envFileText("intel")), "intel")
  assert.strictEqual(M.envChoiceFromFile(M.envFileText("rtx")), "rtx")
  assert.strictEqual(M.envChoiceFromFile(""), "modified")
  assert.strictEqual(M.envChoiceFromFile(M.envFileText("rtx") + "export X=1\n"), "modified")
  assert.strictEqual(M.envChoiceFromFile(M.envFileText("rtx").replace("base: rtx", "base: intel")), "modified")
  assert.strictEqual(M.envChoiceFromFile("export AQ_DRM_DEVICES=/dev/dri/card1\n"), "modified")
  assert.deepStrictEqual(M.ENV_OPTIONS.map(o => o.value), M.ENV_CHOICES)
  assert.deepStrictEqual(M.ENV_OPTIONS.map(o => o.label), ["Auto", "Intel", "RTX"])
  assert.strictEqual(M.showEnvChoice, undefined, "the dropdown is not gated on the mode")
  assert.strictEqual(M.LOGOUT_TEXT, "Log out to apply.")
})

test("env file: the status after a pick follows the MUX state", () => {
  assert.strictEqual(M.envStatusText({ current: "mshybrid", pending: false, target: "" }), "Log out to apply.")
  assert.strictEqual(M.envStatusText({ current: "mshybrid", pending: true, target: "discrete" }), "Log out to apply.")
  assert.strictEqual(M.envStatusText({ current: "discrete", pending: true, target: "mshybrid" }), "Applies once MSHybrid is active.")
  assert.strictEqual(M.envStatusText({ current: "integrated", pending: true, target: "mshybrid" }), "Applies once MSHybrid is active.")
  for (const d of [{ current: "discrete", pending: false, target: "" }, { current: "discrete", pending: true, target: "integrated" },
    { current: "integrated", pending: false, target: "" }, {}, null, undefined])
    assert.strictEqual(M.envStatusText(d), "Saved. Takes effect only in MSHybrid.", JSON.stringify(d))
  assert.ok(/text: MuxState\.envError !== "" \? MuxState\.envError : Model\.envStatusText\(MuxState\.debug\)/.test(read("BarWidget.qml")))
})

// ------------------------------------------------------------- the QML

const qmlFiles = fs.readdirSync(pluginDir).filter(f => f.endsWith(".qml"))
const qmlCode = file => read(file).replace(/\/\/.*$/gm, "")

test("every Model.<name> the QML uses exists in Model.js", () => {
  for (const file of qmlFiles) {
    const qml = qmlCode(file).replace(/^import\s+.*$/gm, "")
    for (const m of qml.matchAll(/\bModel\.([A-Za-z_]\w*)/g))
      assert.ok(NAMES.includes(m[1]), file + " uses Model." + m[1] + ", not in Model.js")
  }
})

test("every MuxState.<name> the widget uses exists; MuxState is a declared singleton", () => {
  const state = qmlCode("MuxState.qml")
  const defined = new Set([...state.matchAll(/^\s*(?:readonly\s+)?property\s+\w+\s+(\w+)|^\s*function\s+(\w+)\s*\(|^\s*signal\s+(\w+)/gm)]
    .map(m => m[1] || m[2] || m[3]))
  for (const m of qmlCode("BarWidget.qml").matchAll(/\bMuxState\.([A-Za-z_]\w*)/g)) assert.ok(defined.has(m[1]), "MuxState." + m[1])
  assert.ok(/^singleton MuxState 1\.0 MuxState\.qml$/m.test(read("qmldir")))
  assert.ok(/^pragma Singleton$/m.test(read("MuxState.qml")))
})

// The body of the QML block whose "{" is at `open`, with nested blocks and
// string literals blanked out.
const ownBody = (qml, open) => {
  let depth = 0, out = ""
  for (let i = open; i < qml.length; i++) {
    const c = qml[i]
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < qml.length && qml[j] !== c) j += qml[j] === "\\" ? 2 : 1
      if (depth === 1) out += c + c
      i = j
      continue
    }
    if (c === "{") { depth++; if (depth === 1) continue }
    if (c === "}") { depth--; if (depth === 0) return out; continue }
    if (depth === 1) out += c
  }
  throw new Error("unbalanced block at " + open)
}
const textBlocks = (qml) => [...qml.matchAll(/(^|[\s:])Text\s*\{/gm)].map(m => {
  const open = m.index + m[0].length - 1
  return [qml.slice(0, open).split("\n").length, ownBody(qml, open)]
})

test("every Text declares textFormat: Text.PlainText, each in its own block", () => {
  let total = 0
  for (const file of qmlFiles) {
    for (const [line, body] of textBlocks(qmlCode(file))) {
      total++
      const own = (body.match(/(^|[\s;])textFormat:\s*Text\.PlainText\b/g) || []).length
      assert.strictEqual(own, 1, file + ":" + line + ": a Text with " + own + " own textFormat: Text.PlainText")
    }
  }
  assert.ok(total >= 15, "Text blocks found: " + total)
})

test("processes: every command and execDetached argv comes from the model; no shell around pkexec", () => {
  for (const file of qmlFiles) {
    const qml = qmlCode(file)
    for (const m of qml.matchAll(/\.command\s*=\s*([^\n]+)/g))
      assert.ok(/^Model\.\w+\(/.test(m[1].trim()) || m[1].trim() === "argv", file + ": command = " + m[1])
    for (const m of qml.matchAll(/execDetached\(([^)\n]*)/g))
      assert.ok(/^(Model\.\w+|argv)$/.test(m[1].trim()), file + ": execDetached(" + m[1])
    assert.ok(!/\bcommand:\s*\[/.test(qml), file + " has an inline command array")
    assert.ok(!/"pkexec"|"sudo"|"sh"|"bash"|"-c"/.test(qml), file + " builds a command itself")
  }
  const state = qmlCode("MuxState.qml")
  assert.ok(/var argv = Model\.switchArgv\(root\.binaryPath, root\.switchMode, root\.hardware\.flags\)/.test(state))
  assert.ok(/switchProc\.command = argv/.test(state))
  assert.strictEqual((state.match(/switchProc\.running = true/g) || []).length, 1, "the switch starts in one place")
  // That place is after the fresh ownership and AC verdicts.
  const start = state.slice(state.indexOf("function startSwitch()"))
  const body = start.slice(0, start.indexOf("\n  }\n"))
  assert.ok(body.indexOf("Model.ownershipVerdict") < body.indexOf("switchProc.running = true"))
  assert.ok(body.indexOf("checkAc.result !== true") < body.indexOf("switchProc.running = true"))
  assert.ok(/stdout: SplitParser/.test(state) && /stderr: SplitParser/.test(state))
  // Raw chunks, cut into lines by the model; the tails flushed before the outcome.
  const proc = state.slice(state.indexOf("id: switchProc"))
  for (const [stream, buf] of [["stdout", "stdoutBuf"], ["stderr", "stderrBuf"]]) {
    const parser = proc.slice(proc.indexOf(stream + ": SplitParser {"))
    const block = parser.slice(0, parser.indexOf("\n    }\n"))
    assert.ok(/splitMarker: ""/.test(block), stream + " is read in raw chunks")
    assert.ok(block.indexOf("Model.splitChunk(switchProc." + buf + ", data)") !== -1, stream + " goes through Model.splitChunk")
    assert.ok(body.indexOf("switchProc." + buf + " = Model.newLineBuffer()") < body.indexOf("switchProc.running = true")
      && body.indexOf("switchProc." + buf + " = Model.newLineBuffer()") !== -1, stream + " buffer reset at start")
  }
  const exited = state.slice(state.indexOf("function switchExited()"))
  const exitBody = exited.slice(0, exited.indexOf("\n  }\n"))
  const flushOut = exitBody.indexOf("Model.flushLine(switchProc.stdoutBuf)")
  const flushErr = exitBody.indexOf("Model.flushLine(switchProc.stderrBuf)")
  assert.ok(exitBody.indexOf('root.phase !== "running"') < flushOut && flushOut < flushErr
    && flushErr < exitBody.indexOf("Model.switchOutcome"), "switchExited flushes stdout, then stderr, before the outcome")
  assert.ok(/if \(root\.busy \|\| !Model\.isMode\(mode\)\) return false/.test(state), "one switch at a time")
  const bar = qmlCode("BarWidget.qml")
  assert.ok(/Quickshell\.execDetached\(Model\.SHUTDOWN_ARGV\)/.test(bar))
  assert.ok(/onConfirmed: root\.confirmSwitch\(\)/.test(bar), "the switch is asked for only from the confirmation")
  assert.strictEqual((bar.match(/MuxState\.requestSwitch\(/g) || []).length, 1)
})

test("polling: AC every AC_POLL_MS only while a panel is open; no mode polling", () => {
  const state = qmlCode("MuxState.qml")
  assert.ok(/interval: Model\.AC_POLL_MS\s*\n\s*running: root\.openPanels\.length > 0/.test(state))
  assert.strictEqual(M.AC_POLL_MS, 2000)
  const timers = state.match(/\bTimer \{/g) || []
  assert.strictEqual(timers.length, 6, "the start delay, the AC poll, the check, gate, env and env read watchdogs only")
  const gw = state.slice(state.lastIndexOf("Timer {", state.indexOf("id: gateWatchdog")))
  assert.ok(/^Timer \{\s*id: gateWatchdog\s*interval: Model\.GATE_TIMEOUT_MS\s*repeat: false/.test(gw), "the gate watchdog never repeats")
  assert.ok(!/repeat: true[\s\S]{0,80}readDebug/.test(state))
})

test("files: only the env file is written, through the model's argv; read bounded, never a FileView", () => {
  const state = qmlCode("MuxState.qml")
  assert.ok(/readonly property string envFilePath: Model\.envFilePath\(root\.home\)/.test(state))
  assert.ok(!/FileView|setText\(/.test(state), "no unbounded FileView read")
  assert.ok(/Model\.envRemoveArgv\(root\.home\) : Model\.envWriteArgv\(root\.home, value\)/.test(state))
  assert.ok(/var argv = Model\.envReadArgv\(root\.home\)/.test(state))
  assert.ok(/Model\.envReadOutcome\(root\.envError, root\.envFilePath, envReadProc\.started, envReadProc\.exitCode,\s*envReadProc\.exitStatus, envReadProc\.out, envProc\.running\)/.test(state))
  assert.ok(!/hypr/.test(state.replace(/Hyprland/g, "")), "nothing under ~/.config/hypr")
})

test("env choice: one change at a time; a choice made meanwhile is applied after it", () => {
  const state = qmlCode("MuxState.qml")
  const set = state.slice(state.indexOf("function setEnvChoice("))
  const body = set.slice(0, set.indexOf("\n  }\n"))
  // The queue is checked before the "same as now" shortcut, so RTX then Auto
  // while RTX is written is not dropped.
  assert.ok(body.indexOf("root.envQueued = value") !== -1)
  assert.ok(body.indexOf("if (root.envBusy)") < body.indexOf("value === root.envChoice"))
  const done = state.slice(state.indexOf("function envDone(run)"))
  assert.ok(/var next = envProc\.timedOut \|\| unstarted \? "" : root\.envQueued[\s\S]*root\.startEnv\(next\)/.test(done.slice(0, done.indexOf("\n  }\n"))))
  assert.strictEqual((state.match(/envProc\.running = true/g) || []).length, 1, "every env change starts in one place")
  // envError is cleared only by a choice that starts at once (after the
  // queue and "same as now" checks), never by a queued one started from
  // envDone; the live flow in tests/run.sh checks the behaviour.
  assert.ok(body.indexOf("value === root.envChoice") < body.indexOf('root.envError = ""'))
  assert.ok(body.indexOf('root.envError = ""') < body.indexOf("root.startEnv(value)"))
  const start = state.slice(state.indexOf("function startEnv("))
  assert.ok(!/envError/.test(start.slice(0, start.indexOf("\n  }\n"))), "startEnv leaves envError alone")
  assert.strictEqual((state.match(/root\.envError = ""/g) || []).length, 1, "cleared in setEnvChoice only")
  // After every read back, the dropdown follows the file on disk, even when
  // envChoice did not change (a failed pick does not stay shown).
  assert.ok(/root\.envError = r\.error\s*root\.envChoice = r\.choice\s*root\.envRead\(\)/.test(state))
  assert.ok(/function onEnvRead\(\) \{ root\.syncEnvDropdown\(\) \}/.test(qmlCode("BarWidget.qml")))
})

test("env choice: the dropdown is shown in every mode; staging a mode never touches the file", () => {
  const bar = qmlCode("BarWidget.qml")
  const at = bar.indexOf("id: envDropdown")
  const col = bar.lastIndexOf("Column {", at)
  assert.ok(col !== -1 && !/\bvisible:/.test(ownBody(bar, col + "Column ".length)), "the dropdown's Column has no visible: gate")
  assert.ok(!/showEnv/.test(bar))
  assert.ok(/takes effect only in MSHybrid, after you log out and back in; in Discrete or Integrated the file is inert/.test(read("BarWidget.qml")))
  const state = qmlCode("MuxState.qml")
  const exited = state.slice(state.indexOf("function switchExited()"))
  assert.ok(!/Env|env/.test(exited.slice(0, exited.indexOf("\n  }\n"))), "the switch's end leaves the env file alone")
  assert.ok(!/removeEnvFile/.test(state))
  // The file is removed only for Auto, through the one start.
  assert.strictEqual((state.match(/Model\.envRemoveArgv\(/g) || []).length, 1)
  assert.ok(/value === "auto" \? Model\.envRemoveArgv\(root\.home\)/.test(state))
})

test("switch: pgrep runs before pkexec, after this plugin's own debug read", () => {
  const state = qmlCode("MuxState.qml")
  assert.ok(/checkRunning\.command = Model\.pgrepArgv\(\)/.test(state))
  const start = state.slice(state.indexOf("function startSwitch()"))
  const body = start.slice(0, start.indexOf("\n  }\n"))
  assert.ok(body.indexOf("checkRunning.result === undefined") !== -1)
  assert.ok(body.indexOf("Model.runningProblem(checkRunning.result)") < body.indexOf("switchProc.running = true"))
  assert.ok(/if \(debugProc\.running\) root\.pgrepWaiting = true\s*else checkRunning\.running = true/.test(state))
  assert.ok(/debugProc\.running \|\| root\.phase === "checking"/.test(state), "no debug read starts while a switch is checked")
})

test("panel: keyboard cursor, the staged lock line, per-row reasons, stale results cleared", () => {
  const bar = qmlCode("BarWidget.qml")
  assert.ok(/PanelKeyCatcher \{\s*id: keyCatcher/.test(bar))
  assert.ok(/focusTarget: root\.keyTarget === "inert" \? inertKeys : \(root\.keyTarget === "dialog" \? dialogKeys : keyCatcher\)/.test(bar))
  assert.ok(/Model\.cursorStops\(root\.rows, \{ canSetUp: MuxState\.canSetUp, canShutDown: root\.canShutDown \}\)/.test(bar))
  assert.ok(/readonly property bool canShutDown: !MuxState\.busy && Model\.offersShutdown\(root\.lockNotice\)/.test(bar))
  assert.ok(/function shutDownNow\(\) \{\s*root\.shutdownOffered = false\s*if \(!Model\.mayShutDown\(root\.lockState\)\) return\s*Quickshell\.execDetached/.test(bar))
  assert.ok(/root\.switchMode = mode\s*root\.switchSelection = Model\.selectionKind\(\{ debug: root\.debug, staged: root\.stagedRecord \}\)/.test(qmlCode("MuxState.qml")),
    "the refusal is worded by the selection at the request")
  for (const k of ['"setup"', '"env"', '"shutdown"', "modeButton.key"])
    assert.ok(new RegExp("hasCursor: root\\.cursorActive && root\\.cursorAt === " + k.replace(/\./g, "\\.")).test(bar), k)
  // No cancel path: the confirmation is a plain Switch, and the lock is one
  // line under the modes.
  assert.ok(!/confirmCancel|isCancel|switchCancel|Keep pending|Cancel switch/.test(bar + qmlCode("MuxState.qml")))
  assert.ok(/message: Model\.confirmMessage\(root\.confirmMode, root\.warnIntegrated\)/.test(bar))
  assert.ok(/MuxState\.requestSwitch\(root, mode\)/.test(bar))
  // Confirming re-checks the row: a mode no longer offered does not run.
  const confirm = bar.slice(bar.indexOf("function confirmSwitch()"))
  const confirmBody = confirm.slice(0, confirm.indexOf("\n  }\n"))
  assert.ok(/if \(!row \|\| row\.action !== "switch" \|\| !row\.enabled\) return/.test(confirmBody))
  assert.ok(confirmBody.indexOf("root.rows.find(") < confirmBody.indexOf("MuxState.requestSwitch("))
  assert.ok(/readonly property var lockState: \(\{ debug: MuxState\.debug, outcome: MuxState\.outcome, busy: MuxState\.busy,\s*unavailableReason: MuxState\.unavailableReason, flag: MuxState\.flagRecord, staged: MuxState\.stagedRecord \}\)/.test(bar))
  assert.ok(/readonly property var lockNotice: Model\.lockNotice\(root\.lockState\)/.test(bar))
  assert.ok(/ac: MuxState\.ac,\s*flag: MuxState\.flagRecord,\s*staged: MuxState\.stagedRecord\s*\}\)/.test(bar), "the rows and the bar see the remembered flag and staged switch")
  const lock = bar.indexOf("text: root.lockNotice.text")
  assert.ok(lock > bar.indexOf("model: root.rows"), "the lock line follows the mode rows")
  const lockRow = bar.slice(bar.lastIndexOf("RowLayout {", lock), bar.indexOf("onClicked:", lock) + 80)
  assert.ok(/visible: root\.lockNotice\.kind !== ""/.test(lockRow))
  assert.ok(/color: root\.lockNotice\.urgent \? root\.urgent : root\.dim/.test(lockRow))
  // Shut down now on it: the one shutdown dialog, never the command itself.
  assert.ok(/text: "Shut down now"/.test(lockRow) && /visible: root\.canShutDown/.test(lockRow) && /onClicked: root\.offerShutdown\(root\.lockNotice\.kind\)/.test(lockRow))
  assert.ok(!/execDetached/.test(lockRow))
  assert.ok(/else if \(a\.kind === "shutdown"\) root\.offerShutdown\(root\.lockNotice\.kind\)/.test(bar), "the cursor opens the same dialog")
  assert.ok(/message: Model\.shutdownMessage\(root\.shutdownKind\)/.test(bar))
  assert.ok(/if \(Model\.offerShutdownAfterSwitch\(outcome, reopened\)\) root\.offerShutdown\("staged"\)/.test(bar))
  assert.strictEqual((bar.match(/ConfirmDialog \{/g) || []).length, 2, "the switch and the shutdown dialogs only")
  assert.strictEqual((bar.match(/Quickshell\.execDetached\(Model\.SHUTDOWN_ARGV\)/g) || []).length, 1, "one shutdown path")
  // The refusal is said once: on the lock line, not repeated as the result.
  assert.ok(/visible: MuxState\.busy \|\| !\(MuxState\.outcome && MuxState\.outcome\.lock === true\)/.test(bar))
  assert.ok(/text: modeRow\.row \? modeRow\.row\.reason : ""/.test(bar))
  assert.ok(!/root\.blocker/.test(bar), "no separate blocker line repeating AC or busy")
  assert.ok(/if \(root\.reopenForOutcome\) root\.reopenForOutcome = false\s*else if \(!MuxState\.busy\) MuxState\.clearOutcome\(\)/.test(bar))
  assert.ok(/root\.reopenForOutcome = true\s*root\.open\(\)/.test(bar))
  assert.ok(!/value: "auto"/.test(bar), "the dropdown's value comes from syncEnvDropdown only")
  // The unavailable reason is information, not an error colour.
  const i = bar.indexOf("text: MuxState.unavailableReason")
  assert.ok(/color: root\.foreground/.test(bar.slice(i, i + 200)))
})

// Qt::Key values (qnamespace.h); the live flow in tests/run.sh checks
// Model.KEY against the engine's own Qt.Key_* too.
const QT_KEY = { Escape: 0x01000000, Tab: 0x01000001, Backtab: 0x01000002, Return: 0x01000004, Enter: 0x01000005,
  Left: 0x01000012, Right: 0x01000014, Up: 0x01000013, Down: 0x01000015, Space: 0x20, Delete: 0x01000007, Backspace: 0x01000003 }

test("dialog keys: only ConfirmDialog's set acts; letters, h/l/j/k and Space do nothing", () => {
  assert.deepStrictEqual(M.KEY, { Escape: QT_KEY.Escape, Tab: QT_KEY.Tab, Backtab: QT_KEY.Backtab, Return: QT_KEY.Return,
    Enter: QT_KEY.Enter, Left: QT_KEY.Left, Right: QT_KEY.Right })
  assert.strictEqual(M.dialogKeyAction(QT_KEY.Escape), "close")
  for (const k of ["Left", "Right", "Tab", "Backtab"]) assert.strictEqual(M.dialogKeyAction(QT_KEY[k]), "toggle", k)
  for (const k of ["Return", "Enter"]) assert.strictEqual(M.dialogKeyAction(QT_KEY[k]), "activate", k)
  // Text keys: Qt::Key for a letter is its upper-case code point.
  const text = "hello world, the quick brown fox jumps over the lazy dog 0123456789 ;'[]-=/"
  for (const ch of text) assert.strictEqual(M.dialogKeyAction(ch.toUpperCase().codePointAt(0)), "", JSON.stringify(ch))
  for (const k of ["Space", "Up", "Down", "Delete", "Backspace"]) assert.strictEqual(M.dialogKeyAction(QT_KEY[k]), "", k)
  for (const v of [undefined, null, "", "h", "l", " ", "Return", 0, NaN]) assert.strictEqual(M.dialogKeyAction(v), "", String(v))
})

test("dialog keys: the widget routes every key of an open dialog through dialogKeyAction, by key code only", () => {
  const bar = qmlCode("BarWidget.qml")
  const fn = bar.slice(bar.indexOf("function dialogKeyPressed(event)"))
  const body = fn.slice(0, fn.indexOf("\n  }\n"))
  assert.ok(/event\.accepted = true/.test(body), "every key is swallowed")
  assert.ok(/root\.dialogKey\(d, Model\.dialogKeyAction\(event\.key\)\)/.test(body))
  assert.ok(!/event\.text/.test(body), "the key's text is never read")
  // dialogKey is reached from there and nowhere else.
  assert.strictEqual((bar.match(/root\.dialogKey\(/g) || []).length, 1)
  // The catcher is blocked while a dialog is open and has no dialog branch.
  const at = bar.indexOf("PanelKeyCatcher {")
  const catcher = ownBody(bar, at + "PanelKeyCatcher ".length)
  assert.ok(/blocked: envDropdown\.popupOpen \|\| root\.dialogOpen \|\| root\.keysInert/.test(catcher))
  assert.ok(!/openDialog|dialogKey|selectedIndex|confirmed|canceled/.test(catcher), "no dialog key in the catcher")
  // dialogKeys takes the keys, and the focus follows the dialogs.
  assert.ok(/id: dialogKeys\s*Keys\.priority: Keys\.BeforeItem\s*Keys\.onPressed: function\(event\) \{ root\.dialogKeyPressed\(event\) \}/.test(bar))
  assert.ok(/onKeyTargetChanged: if \(root\.opened\) root\.keyTargetItem\(\)\.forceActiveFocus\(\)/.test(bar))
  assert.ok(/return root\.keyTarget === "inert" \? inertKeys : \(root\.keyTarget === "dialog" \? dialogKeys : keyCatcher\)/.test(bar))
  assert.ok(/focusTarget: root\.keyTarget === "inert" \? inertKeys : \(root\.keyTarget === "dialog" \? dialogKeys : keyCatcher\)/.test(bar))
  assert.ok(/readonly property bool dialogOpen: confirmDialog\.opened \|\| shutdownDialog\.opened/.test(bar))
  // A dialog opening closes the dropdown's list, which would block the
  // catcher after the dialog.
  assert.ok(/onDialogOpenChanged: if \(root\.dialogOpen\) envDropdown\.close\(\)/.test(bar))
  assert.strictEqual((bar.match(/forceActiveFocus\(\)/g) || []).length, 2, "the focus is only ever moved to keyTargetItem()")
  // ConfirmDialog's own handleKey is not used (it is the same set, but the
  // widget's filter is the tested one).
  assert.ok(!/handleKey/.test(bar))
})

test("reopened panel: key-inert after reopening itself, until the pointer, a user opening or closing", () => {
  assert.strictEqual(M.keysInert(false, "selfOpen"), true)
  assert.strictEqual(M.keysInert(true, "selfOpen"), true)
  for (const what of ["userOpen", "pointer", "close"])
    for (const before of [true, false]) assert.strictEqual(M.keysInert(before, what), false, what)
  for (const what of [undefined, null, "", "key", "Space", "Return", "tab", "hover", "SelfOpen"]) {
    assert.strictEqual(M.keysInert(true, what), true, String(what))
    assert.strictEqual(M.keysInert(false, what), false, String(what))
  }
  for (const before of [undefined, null, 1, "true"]) assert.strictEqual(M.keysInert(before, "key"), false, String(before))
  // Only Esc does anything, and it closes.
  assert.strictEqual(M.inertKeyAction(QT_KEY.Escape), "close")
  for (const k of ["Space", "Return", "Enter", "Tab", "Backtab", "Left", "Right", "Up", "Down", "Delete", "Backspace"])
    assert.strictEqual(M.inertKeyAction(QT_KEY[k]), "", k)
  for (const ch of "git status git log hjkl x") assert.strictEqual(M.inertKeyAction(ch.toUpperCase().codePointAt(0)), "", JSON.stringify(ch))
  for (const v of [undefined, null, "", "Escape", 0, NaN]) assert.strictEqual(M.inertKeyAction(v), "", String(v))
  // The focus: inertKeys while inert (even with a dialog open), then the
  // dialog's, then the catcher.
  assert.strictEqual(M.keyTarget({ inert: true, dialogOpen: false }), "inert")
  assert.strictEqual(M.keyTarget({ inert: true, dialogOpen: true }), "inert")
  assert.strictEqual(M.keyTarget({ inert: false, dialogOpen: true }), "dialog")
  assert.strictEqual(M.keyTarget({ inert: false, dialogOpen: false }), "panel")
  for (const s of [undefined, null, {}, { inert: 1 }, { inert: "true" }]) assert.strictEqual(M.keyTarget(s), "panel", JSON.stringify(s))
})

test("reopened panel: only a real pointer move wakes it, never the first sample or jitter", () => {
  assert.strictEqual(M.POINTER_MOVE_PX, 2)
  let r = M.pointerMove(null, 100, 50)
  assert.deepStrictEqual(r, { sample: { x: 100, y: 50 }, moved: false }, "the first position is a sample")
  // Repeats and jitter within the threshold, against the first sample.
  for (const [x, y] of [[100, 50], [101, 50], [102, 52], [98, 48], [100.5, 49.5]]) {
    r = M.pointerMove({ x: 100, y: 50 }, x, y)
    assert.deepStrictEqual(r, { sample: { x: 100, y: 50 }, moved: false }, JSON.stringify([x, y]))
  }
  for (const [x, y] of [[103, 50], [97, 50], [100, 53], [100, 47], [140, 90]])
    assert.strictEqual(M.pointerMove({ x: 100, y: 50 }, x, y).moved, true, JSON.stringify([x, y]))
  // Slow jitter accumulates against the first sample: it is kept, not moved.
  let s = M.pointerMove(null, 0, 0).sample
  let woke = false
  for (let x = 0.5; x <= 4 && !woke; x += 0.5) { r = M.pointerMove(s, x, 0); s = r.sample; woke = r.moved }
  assert.ok(woke, "small steps add up to a move")
  for (const [x, y] of [[NaN, 1], [1, undefined], ["a", 1], [Infinity, 0]]) {
    assert.deepStrictEqual(M.pointerMove(null, x, y), { sample: null, moved: false }, String([x, y]))
    assert.deepStrictEqual(M.pointerMove({ x: 0, y: 0 }, x, y), { sample: { x: 0, y: 0 }, moved: false }, String([x, y]))
  }
})

test("reopened panel: the widget wires the gate thinly, from opening to keys, cursor and pointer", () => {
  const bar = qmlCode("BarWidget.qml")
  const opened = bar.slice(bar.indexOf("onOpenedChanged: {"))
  const openedBody = opened.slice(0, opened.indexOf("\n  }\n"))
  // The state is decided before reopenForOutcome is reset.
  assert.ok(/if \(root\.opened\) \{\s*root\.wakeKeys\(root\.reopenForOutcome \? "selfOpen" : "userOpen"\)\s*root\.pointerSample = null\s*root\.cursorActive = false/.test(openedBody))
  assert.ok(openedBody.indexOf("root.wakeKeys(root.reopenForOutcome") < openedBody.indexOf("root.reopenForOutcome = false"))
  assert.ok(/return\s*\}\s*root\.wakeKeys\("close"\)/.test(openedBody), "closing ends it")
  assert.ok(/root\.keysInert = Model\.keysInert\(root\.keysInert, what\)/.test(bar))
  assert.strictEqual((bar.match(/root\.keysInert = /g) || []).length, 1, "keysInert is set in wakeKeys only")
  assert.ok(/readonly property string keyTarget: Model\.keyTarget\(\{ inert: root\.keysInert, dialogOpen: root\.dialogOpen \}\)/.test(bar))
  // inertKeys swallows every key; only Esc, through the model, closes.
  const fn = bar.slice(bar.indexOf("function inertKeyPressed(event)"))
  const body = fn.slice(0, fn.indexOf("\n  }\n"))
  assert.ok(/event\.accepted = true\s*if \(Model\.inertKeyAction\(event\.key\) === "close"\) root\.close\(\)/.test(body))
  assert.ok(!/event\.text/.test(body))
  assert.ok(/id: inertKeys\s*Keys\.priority: Keys\.BeforeItem\s*Keys\.onPressed: function\(event\) \{ root\.inertKeyPressed\(event\) \}/.test(bar))
  // The catcher's own handlers check it too, and so does the cursor.
  const at = bar.indexOf("PanelKeyCatcher {")
  const catcher = bar.slice(at, bar.indexOf("id: dialogKeys", at))
  assert.ok(/onMoveRequested: function\(dx, dy\) \{\s*if \(root\.keysInert\) return/.test(catcher))
  assert.ok(/onActivateRequested: \{\s*if \(root\.keysInert\) return/.test(catcher))
  assert.ok(/onTabRequested: function\(direction\) \{ if \(!root\.keysInert\) root\.switchPanel\(direction\) \}/.test(catcher))
  assert.ok(/function pointAt\(key\) \{\s*if \(root\.keysInert\) return/.test(bar))
  // The pointer: moves in window coordinates through inertPointer, gated on
  // the panel's focus prime, and a press through inertPress.
  assert.ok(/onPointChanged: if \(panelHover\.hovered\) root\.pointerAt\(panelHover\.point\.scenePosition\.x, panelHover\.point\.scenePosition\.y\)/.test(bar),
    "a point while the pointer is not over the panel is no sample")
  const ptr = bar.slice(bar.indexOf("function pointerAt(x, y)"))
  assert.ok(/if \(!root\.keysInert\) return\s*var m = Model\.inertPointer\(root\.pointerSample, x, y, panel\.focusPrimed\)\s*root\.pointerSample = m\.sample\s*if \(m\.moved\) root\.wakeKeys\("pointer"\)/.test(ptr.slice(0, ptr.indexOf("\n  }\n"))))
  assert.ok(!/Model\.pointerMove\(root\.pointerSample/.test(bar), "the inert sample never bypasses the focus prime")
  assert.ok(/enabled: root\.keysInert\s*acceptedButtons: Qt\.AllButtons\s*onPressed: function\(mouse\) \{ root\.inertPressed\(mouse\) \}/.test(bar))
  const press = bar.slice(bar.indexOf("function inertPressed(mouse)"))
  assert.ok(/if \(Model\.inertPress\(panel\.focusPrimed\) === "wake"\) \{\s*root\.wakeKeys\("pointer"\)\s*mouse\.accepted = false\s*\} else mouse\.accepted = true/.test(press.slice(0, press.indexOf("\n  }\n"))))
  // The panel's focus prime is the shell's own property.
  assert.ok(/property bool focusPrimed: false/.test(fs.readFileSync("/usr/share/omarchy/shell/Ui/KeyboardPanel.qml", "utf8")) ||
    !fs.existsSync("/usr/share/omarchy/shell/Ui/KeyboardPanel.qml"))
})

test("reopened panel: nothing during the focus prime wakes it or becomes the sample", () => {
  // Before the prime: dropped, whatever the sample and however far.
  for (const primed of [false, undefined, null, 1, "true"]) {
    assert.deepStrictEqual(M.inertPointer(null, 100, 50, primed), { sample: null, moved: false }, String(primed))
    assert.deepStrictEqual(M.inertPointer({ x: 0, y: 0 }, 500, 500, primed), { sample: null, moved: false }, String(primed))
    assert.strictEqual(M.inertPress(primed), "swallow", String(primed))
  }
  assert.strictEqual(M.inertPress(true), "wake")
  // After it: exactly pointerMove, the first position after the prime being
  // the sample.
  let r = M.inertPointer(M.inertPointer(null, 10, 10, false).sample, 200, 100, true)
  assert.deepStrictEqual(r, { sample: { x: 200, y: 100 }, moved: false }, "the first primed position is the sample")
  assert.deepStrictEqual(M.inertPointer(r.sample, 201.5, 98.5, true), { sample: { x: 200, y: 100 }, moved: false })
  assert.deepStrictEqual(M.inertPointer(r.sample, 210, 100, true), { sample: { x: 200, y: 100 }, moved: true })
  assert.deepStrictEqual(M.inertPointer(r.sample, NaN, 1, true), { sample: { x: 200, y: 100 }, moved: false })
})

test("dialogs: a hover never selects the confirm button, only the dialog's keys do", () => {
  assert.strictEqual(M.DIALOG_SAFE_INDEX, 0)
  // The safe button is always kept.
  for (const o of [undefined, null, {}, { keyed: true }, { keyed: false }, { pointerMoved: true }])
    assert.strictEqual(M.dialogSelection(0, o), 0, JSON.stringify(o))
  // The confirm button: only from the keys. A hover is never keyed, whether
  // or not the pointer moved (a layout change can slide the button under a
  // resting pointer at any time).
  assert.strictEqual(M.dialogSelection(1, { keyed: true }), 1)
  for (const o of [undefined, null, {}, { keyed: false }, { keyed: 1 }, { keyed: "true" }, { pointerMoved: true }, { keyed: false, pointerMoved: true }])
    assert.strictEqual(M.dialogSelection(1, o), 0, JSON.stringify(o))
  // Anything that is not one of the two buttons is the safe one.
  for (const i of [-1, 2, undefined, null, "1", NaN]) assert.strictEqual(M.dialogSelection(i, { keyed: true }), 0, String(i))
})

test("dialogs: the widget passes every selection change through dialogSelection", () => {
  const bar = qmlCode("BarWidget.qml")
  for (const id of ["confirmDialog", "shutdownDialog"]) {
    assert.ok(new RegExp("onOpenedChanged: if \\(" + id + "\\.opened\\) root\\.dialogOpened\\(" + id + "\\)").test(bar), id)
    assert.ok(new RegExp("onSelectedIndexChanged: root\\.keepDialogSelection\\(" + id + "\\)").test(bar), id)
  }
  const opened = bar.slice(bar.indexOf("function dialogOpened(dialog)"))
  assert.ok(/\{\s*dialog\.selectedIndex = Model\.DIALOG_SAFE_INDEX\s*\}/.test(opened.slice(0, opened.indexOf("\n  }\n") + 4)))
  const keep = bar.slice(bar.indexOf("function keepDialogSelection(dialog)"))
  assert.ok(/var keep = Model\.dialogSelection\(dialog\.selectedIndex, \{ keyed: root\.dialogKeyed \}\)\s*if \(keep !== dialog\.selectedIndex\) dialog\.selectedIndex = keep/.test(keep.slice(0, keep.indexOf("\n  }\n"))))
  // keyed is set only around the dialog keys' toggle.
  const key = bar.slice(bar.indexOf("function dialogKey(dialog, what)"))
  assert.ok(/if \(what === "toggle"\) \{\s*root\.dialogKeyed = true\s*dialog\.selectedIndex = dialog\.selectedIndex === 0 \? 1 : 0\s*root\.dialogKeyed = false\s*\}/.test(key.slice(0, key.indexOf("\n  }\n"))))
  assert.strictEqual((bar.match(/root\.dialogKeyed = true/g) || []).length, 1)
  // No pointer state gates the dialog's selection any more.
  assert.ok(!/dialogPointer/.test(bar), "no pointer-moved path for the dialogs")
  assert.ok(!/pointerMoved/.test(bar))
})

test("panel: closing it closes the dropdown's list", () => {
  const bar = qmlCode("BarWidget.qml")
  const opened = bar.slice(bar.indexOf("onOpenedChanged: {"))
  const body = opened.slice(0, opened.indexOf("\n  }\n"))
  assert.ok(/return\s*\}\s*root\.wakeKeys\("close"\)\s*envDropdown\.close\(\)/.test(body))
})

test("dialogs: each opens on its safe button (Cancel, Later), every time", () => {
  const bar = qmlCode("BarWidget.qml")
  assert.ok(/onOpenedChanged: if \(confirmDialog\.opened\) root\.dialogOpened\(confirmDialog\)/.test(bar))
  assert.ok(/onOpenedChanged: if \(shutdownDialog\.opened\) root\.dialogOpened\(shutdownDialog\)/.test(bar))
  // Index 0 is the cancel button in the shell's ConfirmDialog (handleKey:
  // Enter on 0 is canceled()).
  assert.ok(/cancelText: "Later"/.test(bar) && /cancelText: "Cancel"/.test(bar))
  const offer = bar.slice(bar.indexOf("function offerShutdown(kind)"))
  assert.ok(/shutdownDialog\.selectedIndex = 0/.test(offer.slice(0, offer.indexOf("\n  }\n"))))
  const ask = bar.slice(bar.indexOf("function askSwitch(row)"))
  assert.ok(/confirmDialog\.selectedIndex = 0/.test(ask.slice(0, ask.indexOf("\n  }\n"))))
})

test("shutdown offer: never opened by itself when the panel reopened to show the result", () => {
  const staged = { kind: "success", message: "x", warning: "", offerShutdown: true }
  assert.strictEqual(M.offerShutdownAfterSwitch(staged, true), false)
  assert.strictEqual(M.offerShutdownAfterSwitch(staged, false), true)
  for (const o of [null, undefined, {}, { offerShutdown: false }, { offerShutdown: "true" }, { offerShutdown: 1 }])
    for (const r of [true, false]) assert.strictEqual(M.offerShutdownAfterSwitch(o, r), false, JSON.stringify([o, r]))
  for (const r of [undefined, null, 0, "", "yes"]) assert.strictEqual(M.offerShutdownAfterSwitch(staged, r), true, String(r))
  const bar = qmlCode("BarWidget.qml")
  const fin = bar.slice(bar.indexOf("function onSwitchFinished(owner, outcome)"))
  const body = fin.slice(0, fin.indexOf("\n    }\n"))
  assert.ok(/var reopened = !root\.opened\s*if \(reopened\) \{\s*root\.reopenForOutcome = true\s*root\.open\(\)\s*\}/.test(body))
  assert.ok(/if \(Model\.offerShutdownAfterSwitch\(outcome, reopened\)\) root\.offerShutdown\("staged"\)/.test(body))
  assert.ok(!/shutdownOffered/.test(body), "onSwitchFinished never sets shutdownOffered itself")
  assert.strictEqual((body.match(/offerShutdown\(/g) || []).length, 1, "one offer, behind offerShutdownAfterSwitch")
  // The shutdown dialog opens only through offerShutdown.
  assert.strictEqual((bar.match(/root\.shutdownOffered = true/g) || []).length, 1)
  const offer = bar.slice(bar.indexOf("function offerShutdown(kind)"))
  assert.ok(/root\.shutdownOffered = true/.test(offer.slice(0, offer.indexOf("\n  }\n"))))
})

test("switch checks: a switch asked for while stopped checks are ending says why", () => {
  assert.strictEqual(M.checksEndingProblem(true), M.CHECKS_ENDING_TEXT)
  assert.ok(/Nothing was run\.$/.test(M.CHECKS_ENDING_TEXT))
  assert.ok(/still ending/.test(M.CHECKS_ENDING_TEXT) && /Try again/.test(M.CHECKS_ENDING_TEXT))
  for (const v of [false, undefined, null, 1, "true"]) assert.strictEqual(M.checksEndingProblem(v), "", String(v))
})

test("switch checks: a watchdog refuses a switch still being checked after CHECK_TIMEOUT_MS", () => {
  assert.strictEqual(M.CHECK_TIMEOUT_MS, 15000)
  assert.ok(M.CHECK_TIMEOUT_MS > (M.DEBUG_TIMEOUT_S + M.DEBUG_KILL_AFTER_S) * 1000 + 2000, "longer than a debug read can last")
  const state = qmlCode("MuxState.qml")
  const at = state.indexOf("id: checkWatchdog")
  const timer = state.slice(state.lastIndexOf("Timer {", at), state.indexOf("\n  }\n", at))
  assert.ok(/interval: Model\.CHECK_TIMEOUT_MS\s*repeat: false/.test(timer))
  assert.ok(/if \(root\.phase !== "checking"\) return/.test(timer))
  // Refused before the checks are stopped: one ending as it stops finds the
  // phase over.
  assert.ok(/root\.refused\(Model\.CHECK_TIMEOUT_TEXT\)\s*checkStat\.running = false\s*checkAc\.running = false\s*checkRunning\.running = false/.test(timer))
  const req = state.slice(state.indexOf("function requestSwitch("))
  const reqBody = req.slice(0, req.indexOf("\n  }\n"))
  assert.ok(/checkWatchdog\.restart\(\)\s*return true/.test(reqBody), "armed with every request")
  // A request while stopped checks are still ending is refused with a
  // reason (finish, so the panel shows it), never dropped in silence.
  assert.ok(/var ending = Model\.checksEndingProblem\(checkStat\.running \|\| checkAc\.running \|\| checkRunning\.running\)\s*if \(ending !== ""\) \{\s*root\.switchOwner = owner\s*root\.refused\(ending\)\s*return false\s*\}/.test(reqBody))
  assert.ok(reqBody.indexOf("checksEndingProblem") < reqBody.indexOf("root.phase = \"checking\""), "before anything starts")
  const fin = state.slice(state.indexOf("function finish(outcome)"))
  assert.ok(/checkWatchdog\.stop\(\)/.test(fin.slice(0, fin.indexOf("\n  }\n"))))
  const start = state.slice(state.indexOf("function startSwitch()"))
  const startBody = start.slice(0, start.indexOf("\n  }\n"))
  assert.ok(startBody.indexOf("checkWatchdog.stop()") !== -1 && startBody.indexOf("checkWatchdog.stop()") < startBody.indexOf('root.phase = "running"'))
  // finish() clears the pgrep wait, so a debug read ending later starts no pgrep.
  assert.ok(/root\.pgrepWaiting = false/.test(fin.slice(0, fin.indexOf("\n  }\n"))))
})

test("status gate: a deadline, a short reason, and a stopped or superseded run's end never taken", () => {
  assert.strictEqual(M.GATE_TIMEOUT_MS, 5000)
  assert.ok(M.GATE_TIMEOUT_MS < M.CHECK_TIMEOUT_MS, "a gate run alone, no debug read in it")
  // The run's own timeout (TERM, then KILL to its group) ends it strictly
  // before either caller's deadline, which stays as the backstop.
  assert.strictEqual(M.GATE_RUN_S, 3)
  assert.strictEqual(M.GATE_KILL_AFTER_S, 1)
  assert.ok((M.GATE_RUN_S + M.GATE_KILL_AFTER_S) * 1000 < M.GATE_TIMEOUT_MS, "under the status read's deadline")
  assert.ok((M.GATE_RUN_S + M.GATE_KILL_AFTER_S) * 1000 < M.CHECK_TIMEOUT_MS, "under the switch checks' deadline")
  const argv = M.gateArgv(BIN)
  assert.deepStrictEqual(argv.slice(0, 5), ["timeout", "-k", String(M.GATE_KILL_AFTER_S), String(M.GATE_RUN_S), "bash"],
    "timeout wraps the whole script, so its group, stat included, is signalled")
  assert.strictEqual(argv.filter(a => a === "timeout").length, 1)
  assert.strictEqual(M.gateTimeoutText(BIN),
    "The check of " + BIN + " did not finish within 3 s; a mount on its path may not be answering.")
  const v = M.gateTimeoutVerdict(BIN)
  assert.deepStrictEqual(v, { ok: false, kind: "timeout", reason: M.gateTimeoutText(BIN) })
  assert.strictEqual(M.setupHelps(v, BIN), false, "setup.sh would stat the same path")
  assert.strictEqual(M.setupHelps(M.gateTimeoutVerdict("/home/u/bin/msi-mux-switch"), "/home/u/bin/msi-mux-switch"), false)
  // timeout's own end: 124 when TERM ended the run, a KILL (Qt: crash, signal 9) when it ignored TERM.
  assert.strictEqual(M.gateRunTimedOut(124, 0), true)
  assert.strictEqual(M.gateRunTimedOut(9, 1), true)
  for (const [c, st] of [[0, 0], [1, 0], [124, 1], [9, 0], [15, 1], [143, 0], [137, 0], [-1, -1], [124, undefined], ["124", 0]])
    assert.strictEqual(M.gateRunTimedOut(c, st), false, c + "/" + st)
  // A run that could not be started: its own short reason, no Set up backend.
  const f = M.gateStartFailedVerdict("/home/u/bin/msi-mux-switch")
  assert.deepStrictEqual(f, { ok: false, kind: "unchecked", reason: "The check of /home/u/bin/msi-mux-switch could not be started." })
  assert.strictEqual(M.setupHelps(f, "/home/u/bin/msi-mux-switch"), false)
  // timeout could not run bash (126: not runnable, 127: not found): the same could-not-start verdict,
  // only from a normal exit; a signal's number or any other status is not one.
  assert.strictEqual(M.gateRunNotStarted(126, 0), true)
  assert.strictEqual(M.gateRunNotStarted(127, 0), true)
  for (const [c, st] of [[126, 1], [127, 1], [9, 1], [15, 1], [0, 0], [1, 0], [2, 0], [124, 0], [125, 0], [128, 0], [137, 0],
      [-1, -1], [127, undefined], ["127", 0], [126, "0"]])
    assert.strictEqual(M.gateRunNotStarted(c, st), false, c + "/" + st)
  for (const c of [126, 127]) assert.strictEqual(M.gateRunTimedOut(c, 0), false, "not read as a timeout: " + c)
  // The generation check: only the newest run, for the setting in effect.
  assert.strictEqual(M.gateEndTaken(3, "", 3, ""), true)
  assert.strictEqual(M.gateEndTaken(3, BIN, 3, BIN), true)
  assert.strictEqual(M.gateEndTaken(2, "", 3, ""), false, "a newer run started")
  assert.strictEqual(M.gateEndTaken(3, "", 4, ""), false, "abandoned (the deadline or a new setting counts a run)")
  assert.strictEqual(M.gateEndTaken(3, BIN, 3, ""), false, "the setting changed")
  assert.strictEqual(M.gateEndTaken(3, "", 3, BIN), false)
  for (const run of [0, -1, "3", undefined, null, NaN]) assert.strictEqual(M.gateEndTaken(run, "", run, ""), false, String(run))
})

test("status gate: a path refused by its prefix is never stat'd; the empty read gives that refusal", () => {
  for (const p of ["/mnt/nas/msi-mux-switch", "/media/u/disk/msi-mux-switch", "/run/media/u/x/msi-mux-switch",
    "/run/user/1000/msi-mux-switch", "/mnt"]) {
    assert.deepStrictEqual(M.statusGateArgv(p), [], p)
    assert.notStrictEqual(M.userMountOf(p), "", p)
    // What gateCandidate takes then: an empty read, judged as the gate would.
    const v = M.binaryVerdict(p, p, {}, null, null)
    assert.strictEqual(v.ok, false)
    assert.strictEqual(v.kind, "mount")
    assert.strictEqual(v.reason, M.ownershipVerdict(p, rootStats(p), MI("ext4-root"), FC_OFF).reason, "the prefix refusal, as with a read")
    assert.ok(/ is under \/(mnt|media|run\/media|run\/user), where a user can mount or replace files\. Install msi-mux-switch at \/usr\/bin\/msi-mux-switch/.test(v.reason), v.reason)
    assert.strictEqual(M.setupHelps(v, p), false)
  }
  // Any other valid path is read as before, bounded; an invalid one not at all.
  for (const p of [BIN, M.USR_BINARY, M.OPT_BINARY, "/home/u/bin/msi-mux-switch", "/mntx/msi-mux-switch", "/run/msi-mux-switch"])
    assert.deepStrictEqual(M.statusGateArgv(p), M.gateArgv(p), p)
  for (const p of ["relative", "/opt//x", ""]) assert.deepStrictEqual(M.statusGateArgv(p), [], p)
  // The auto chain: both candidates are read; /opt only after an absent /usr/bin.
  assert.strictEqual(M.firstCandidate(""), M.USR_BINARY)
  assert.ok(M.statusGateArgv(M.firstCandidate("")).length > 0 && M.statusGateArgv(M.OPT_BINARY).length > 0)
  assert.strictEqual(M.autoChoice("", M.USR_BINARY, M.parseGateRead("")), "", "an unfinished read keeps /usr/bin")
  // A set path under a user mount: refused at once, never a candidate chain.
  assert.strictEqual(M.firstCandidate("/mnt/nas/msi-mux-switch"), "/mnt/nas/msi-mux-switch")
  assert.strictEqual(M.autoChoice("/mnt/nas/msi-mux-switch", "/mnt/nas/msi-mux-switch", { stats: {}, mounts: null, fuseConf: null }), "")
})

test("debug read: parsed through parseDebugRead; one run's end is never taken for the next one's", () => {
  const state = qmlCode("MuxState.qml")
  assert.ok(/root\.debug = Model\.parseDebugRead\(debugProc\.out, debugProc\.err, debugProc\.exitCode\)/.test(state))
  assert.ok(!/Model\.parseDebug\(/.test(state))
  assert.ok(/debugProc\.run = \+\+root\.debugRuns/.test(state))
  assert.ok(/var run = debugProc\.run\s*Qt\.callLater\(function\(\) \{\s*if \(debugProc\.run !== run \|\| debugProc\.running\) return\s*debugProc\.exited = true/.test(state))
})

test("debug read: only through the ownership gate, on the stat taken right before it", () => {
  const state = qmlCode("MuxState.qml")
  for (const file of qmlFiles) {
    assert.ok(!/Model\.debugArgv\(|Model\.debugCommand\(|Model\.binaryPresent\(/.test(qmlCode(file)), file + " builds an ungated debug read")
  }
  const fn = state.slice(state.indexOf("function readDebug(stats, mounts, fuseConf)"))
  const body = fn.slice(0, fn.indexOf("\n  }\n"))
  assert.ok(body.length > 0 && state.indexOf("function readDebug(stats, mounts, fuseConf)") !== -1, "readDebug(stats, mounts, fuseConf)")
  assert.ok(/var argv = Model\.debugReadArgv\(root\.binaryPath, stats, mounts, fuseConf, root\.hardware\.flags\)\s*if \(argv\.length === 0\) \{\s*root\.debug = Model\.emptyDebug\(\)\s*return\s*\}/.test(body),
    "gated first; a refused binary leaves no earlier read's state")
  assert.ok(body.indexOf("Model.debugReadArgv") < body.indexOf("debugProc.running = true"))
  assert.ok(body.indexOf("Model.debugReadArgv") < body.indexOf("root.debugAgain = true"), "a read waits only once it passed")
  assert.ok(/if \(debugProc\.running \|\| root\.phase === "checking"\) \{ root\.debugAgain = true; return \}/.test(body), "never while a switch is checked")
  assert.strictEqual((state.match(/debugProc\.running = true/g) || []).length, 1, "the debug read starts in one place")
  // Called from one place: the end of the stat, with that stat's result.
  assert.strictEqual((state.match(/root\.readDebug\(/g) || []).length, 1, "readDebug has one caller")
  // ...through chosen(), which sets the chosen path and its own read together.
  const ch = state.slice(state.indexOf("function chosen(path, gate)"))
  const chBody = ch.slice(0, ch.indexOf("\n  }\n"))
  assert.ok(state.indexOf("function chosen(path, gate)") !== -1)
  assert.ok(/^function chosen\(path, gate\) \{\s*if \(path !== root\.binaryPath\) \{\s*root\.binaryPath = path\s*root\.debug = Model\.emptyDebug\(\)\s*\}\s*root\.gateStop = null\s*root\.mounts = gate\.mounts\s*root\.fuseConf = gate\.fuseConf\s*root\.stats = gate\.stats\s*root\.statRead = true\s*root\.readDebug\(root\.stats, root\.mounts, root\.fuseConf\)$/.test(chBody),
    "the path and its read together; earlier state dropped only when the path changes")
  assert.strictEqual((state.match(/root\.binaryPath = /g) || []).length, 2, "set only by a new setting and by chosen()")
  assert.ok(/root\.binarySetting = p\s*root\.binaryPath = p\s*root\.abandonGate\(\)\s*root\.gateStop = null\s*root\.statRead = false/.test(state),
    "a new setting drops the old choice and abandons a run still going")
  // The status read: the first candidate, then autoChoice's, each gated on its own path.
  const cb = state.slice(state.indexOf("function checkBinary()"))
  const cbBody = cb.slice(0, cb.indexOf("\n  }\n"))
  assert.ok(/^function checkBinary\(\) \{\s*if \(!root\.dmiRead \|\| root\.hardware\.state !== "available"\) return\s*if \(root\.gateProc !== null\) \{ root\.statAgain = true; return \}\s*root\.gateCandidate\(Model\.firstCandidate\(root\.binarySetting\)\)$/.test(cbBody),
    "a read asked for while a run goes on waits for it; none waits for an abandoned run")
  const gc = state.slice(state.indexOf("function gateCandidate(path)"))
  const gcBody = gc.slice(0, gc.indexOf("\n  }\n"))
  assert.ok(/var argv = Model\.statusGateArgv\(path\)\s*if \(argv\.length === 0\) \{\s*root\.chosen\(path, \{ stats: \(\{\}\), mounts: null, fuseConf: null \}\)\s*return\s*\}\s*root\.gateProc = gateRun\.createObject\(root, \{ owner: root, path: path, setting: root\.binarySetting, run: \+\+root\.statRuns,\s*command: argv \}\)\s*gateWatchdog\.restart\(\)\s*root\.gateProc\.running = true$/.test(gcBody),
    "each run a process of its own, numbered, under the deadline")
  assert.strictEqual((state.match(/root\.gateProc\.running = true/g) || []).length, 1, "the status read starts in one place")
  assert.strictEqual((state.match(/gateRun\.createObject\(/g) || []).length, 1)
  assert.strictEqual((state.match(/root\.gateCandidate\(/g) || []).length, 2, "the first candidate and autoChoice's")
  // The end: both the output and the exit, the newest run's only.
  const ge = state.slice(state.indexOf("function gateEnded(p)"))
  const geBody = ge.slice(0, ge.indexOf("\n  }\n"))
  assert.ok(/^function gateEnded\(p\) \{\s*if \(p !== root\.gateProc\) \{\s*root\.freeGate\(p\)\s*return\s*\}\s*if \(!p\.exited \|\| \(p\.started && !p\.outDone\)\) return\s*gateWatchdog\.stop\(\)\s*root\.gateProc = null\s*var path = p\.path, setting = p\.setting, run = p\.run, out = p\.out\s*var stop = !p\.started \|\| Model\.gateRunNotStarted\(p\.exitCode, p\.exitStatus\) \? Model\.gateStartFailedVerdict\(path\)\s*: Model\.gateRunTimedOut\(p\.exitCode, p\.exitStatus\) \? Model\.gateTimeoutVerdict\(path\) : null\s*root\.freeGate\(p\)\s*if \(!Model\.gateEndTaken\(run, setting, root\.statRuns, root\.binarySetting\)\) return\s*if \(stop !== null\) root\.gateStopped\(stop\)\s*if \(root\.statAgain\) \{\s*root\.statAgain = false\s*root\.checkBinary\(\)\s*return\s*\}\s*if \(stop !== null\) return\s*var gate = Model\.parseGateRead\(out\)\s*var next = Model\.autoChoice\(setting, path, gate\)\s*if \(next !== ""\) \{\s*root\.gateCandidate\(next\)\s*return\s*\}\s*root\.chosen\(path, gate\)$/.test(geBody),
    "an abandoned run's end is dropped; a stale or superseded read is dropped; only the chosen path's read is used")
  assert.strictEqual((state.match(/root\.chosen\(/g) || []).length, 2)
  assert.strictEqual((state.match(/gp\.owner\.gateEnded\(gp\)/g) || []).length, 2, "from the stream end and from the exit")
  assert.ok(/onStreamFinished: \{\s*gp\.out = text\s*gp\.outDone = true\s*gp\.owner\.gateEnded\(gp\)\s*\}/.test(state))
  assert.ok(/onRunningChanged: \{\s*if \(gp\.running\) return\s*gp\.exited = true\s*gp\.owner\.gateEnded\(gp\)\s*\}/.test(state))
  // A run that could not be started has no started, exit or stream end: it is over at once.
  assert.ok(/onStarted: gp\.started = true\s*onExited: function\(exitCode, exitStatus\) \{\s*gp\.exitCode = exitCode\s*gp\.exitStatus = exitStatus\s*\}/.test(state))
  // Abandoning: not current first, every later end stale, then stopped.
  const ab = state.slice(state.indexOf("function abandonGate()"))
  const abBody = ab.slice(0, ab.indexOf("\n  }\n"))
  assert.ok(/^function abandonGate\(\) \{\s*gateWatchdog\.stop\(\)\s*var p = root\.gateProc\s*root\.gateProc = null\s*root\.statAgain = false\s*root\.statRuns\+\+\s*if \(p === null\) return\s*p\.running = false\s*root\.freeGate\(p\)$/.test(abBody))
  const fg = state.slice(state.indexOf("function freeGate(p)"))
  assert.ok(/^function freeGate\(p\) \{\s*if \(p\.freed \|\| !p\.exited\) return\s*p\.freed = true\s*p\.destroy\(\)\s*\}/.test(fg), "a running process is never freed")
  assert.strictEqual((state.match(/\.destroy\(\)/g) || []).length, 1, "freed in one place")
  // The deadline: status cleared and the reason set before the run is stopped.
  const gw = state.slice(state.indexOf("id: gateWatchdog"))
  const gwBody = gw.slice(0, gw.indexOf("\n  }\n"))
  assert.ok(/onTriggered: \{\s*var p = root\.gateProc\s*if \(p === null\) return\s*root\.gateStopped\(Model\.gateTimeoutVerdict\(p\.path\)\)\s*root\.abandonGate\(\)\s*\}$/.test(gwBody))
  const gs = state.slice(state.indexOf("function gateStopped(verdict)"))
  assert.ok(/^function gateStopped\(verdict\) \{\s*root\.gateStop = verdict\s*root\.stats = \(\{\}\)\s*root\.mounts = null\s*root\.fuseConf = null\s*root\.statRead = true\s*root\.debug = Model\.emptyDebug\(\)\s*\}/.test(gs),
    "the earlier status and mode are dropped")
  assert.ok(/readonly property var ownership: root\.gateStop !== null \? root\.gateStop\s*: root\.statRead/.test(state),
    "a timed-out or unstarted check is the status until a later run ends")
  assert.ok(!/statProc|statNext|gateNext/.test(state), "no single shared gate process left")
  // Both gate reads are the one stat-and-mounts run, fresh every time.
  assert.ok(!/Model\.statArgv\(|Model\.parseStat\(/.test(state), "no stat without the mount table")
  // The switch's check and the status read use the same gate
  // (Model.statusGateArgv): a path under a user mount is stat'd by neither.
  assert.strictEqual((state.match(/Model\.gateArgv\(/g) || []).length, 0, "only through statusGateArgv")
  assert.strictEqual((state.match(/Model\.statusGateArgv\(/g) || []).length, 2, "the status read and the switch")
  assert.strictEqual((state.match(/Model\.statusGateArgv\(root\.binaryPath\)/g) || []).length, 1, "the switch gates the chosen path, not a new choice")
  const rq = state.slice(state.indexOf("function requestSwitch("))
  const rqBody = rq.slice(0, rq.indexOf("\n  }\n"))
  assert.ok(/var argv = Model\.statusGateArgv\(root\.binaryPath\)\s*if \(argv\.length === 0\) \{\s*root\.switchOwner = owner\s*root\.refused\(Model\.binaryVerdict\(root\.binarySetting, root\.binaryPath, \(\{\}\), null, null\)\.reason \+ " Nothing was run\."\)\s*return false\s*\}/.test(rqBody),
    "a path the gate never stats is refused with its verdict, before any check starts")
  assert.ok(rqBody.indexOf("var argv = Model.statusGateArgv") < rqBody.indexOf('root.phase = "checking"'))
  assert.ok(/checkStat\.command = argv\s*checkStat\.path = root\.binaryPath/.test(rqBody))
  // The switch's fresh read: taken once its output and exit are in; its timeout reads as one.
  const ce = state.slice(state.indexOf("function checkStatEnded()"))
  assert.ok(/^function checkStatEnded\(\) \{\s*if \(!checkStat\.outDone \|\| !checkStat\.exited \|\| checkStat\.result !== null\) return\s*checkStat\.result = Model\.gateRunTimedOut\(checkStat\.exitCode, checkStat\.exitStatus\) \? \{ timedOut: true \}\s*: Model\.gateRunNotStarted\(checkStat\.exitCode, checkStat\.exitStatus\) \? \{ notStarted: true \}\s*: Model\.parseGateRead\(checkStat\.out\)\s*root\.startSwitch\(\)\s*\}/.test(ce))
  assert.ok(/checkStat\.result = null\s*checkStat\.out = ""\s*checkStat\.outDone = false\s*checkStat\.exited = false\s*checkStat\.exitCode = -1\s*checkStat\.exitStatus = -1/.test(state),
    "each switch's check starts from nothing")
  assert.ok(/root\.statRead\s*\? Model\.binaryVerdict\(root\.binarySetting, root\.binaryPath, root\.stats, root\.mounts, root\.fuseConf\)/.test(state))
  assert.ok(!/Model\.ownershipVerdict\(/.test(state), "every verdict shown is binaryVerdict's")
  assert.ok(/Model\.setupHelps\(root\.ownership, root\.binaryPath\)/.test(state), "never for /usr/bin")
  assert.ok(/property string binaryPath: ""/.test(state) && /property string binarySetting: ""/.test(state))
  // Every read asked for again goes through a new stat.
  assert.ok(/root\.debugAgain = false\s*root\.checkBinary\(\)\s*\}\)/.test(state), "after a read ends")
  const fin = state.slice(state.indexOf("function finish(outcome)"))
  assert.ok(/if \(root\.debugAgain && !debugProc\.running\) \{\s*root\.debugAgain = false\s*root\.checkBinary\(\)/.test(fin.slice(0, fin.indexOf("\n  }\n"))), "after a switch")
  const exited = state.slice(state.indexOf("function switchExited()"))
  assert.ok(/root\.debugAgain = true\s*root\.finish\(outcome\)\s*\}/.test(exited.slice(0, exited.indexOf("\n  }\n") + 4)), "a switch's end reads again through finish")
  // A read that ends after the gate failed is dropped, and so is the earlier one.
  const fd = state.slice(state.indexOf("function finishDebug()"))
  const fdBody = fd.slice(0, fd.indexOf("\n  }\n"))
  const drop = "if (!root.ownership.ok) { root.debug = Model.emptyDebug(); return }"
  assert.ok(fdBody.indexOf(drop) !== -1 && fdBody.indexOf(drop) < fdBody.indexOf("root.debug = Model.parseDebugRead"))
  // The switch's own stat refusing the binary drops the earlier read too.
  const ss = state.slice(state.indexOf("function startSwitch()"))
  const ssBody = ss.slice(0, ss.indexOf("\n  }\n"))
  assert.ok(/var gate = checkStat\.result\s*if \(gate\.timedOut === true\) \{\s*root\.gateStopped\(Model\.gateTimeoutVerdict\(checkStat\.path\)\)\s*return root\.refused\(Model\.gateTimeoutText\(checkStat\.path\) \+ " Nothing was run\."\)\s*\}\s*if \(gate\.notStarted === true\) \{\s*var unstarted = Model\.gateStartFailedVerdict\(checkStat\.path\)\s*root\.gateStopped\(unstarted\)\s*return root\.refused\(unstarted\.reason \+ " Nothing was run\."\)\s*\}\s*root\.mounts = gate\.mounts\s*root\.fuseConf = gate\.fuseConf\s*root\.stats = gate\.stats\s*var verdict = Model\.binaryVerdict\(root\.binarySetting, root\.binaryPath, gate\.stats, gate\.mounts, gate\.fuseConf\)\s*if \(!verdict\.ok\) \{\s*root\.debug = Model\.emptyDebug\(\)\s*return root\.refused\(/.test(ssBody),
    "a refused pre-switch stat clears the debug read")
  assert.ok(!/\bpresent\b/.test(state), "no ungated presence flag")
  const bar = qmlCode("BarWidget.qml")
  assert.ok(/meta: Model\.summary\(MuxState\.debug, MuxState\.debugBlocked, MuxState\.stagedRecord\)/.test(bar))
  assert.ok(/readonly property bool debugBlocked: root\.hardware\.state === "unavailable" \|\| \(root\.statRead && !root\.ownership\.ok\)/.test(state))
})

test("flag memory: remembered at the refusal, decided again on every read and boot id, read by argv", () => {
  const state = qmlCode("MuxState.qml")
  assert.ok(/onDebugChanged: root\.flagRecord = Model\.flagMemoryAfterRead\(root\.flagRecord, root\.bootId, root\.debug\)/.test(state))
  assert.ok(/onBootIdChanged: \{\s*root\.flagRecord = Model\.flagMemoryAfterRead\(root\.flagRecord, root\.bootId, root\.debug\)/.test(state))
  assert.strictEqual((state.match(/root\.flagRecord = /g) || []).length, 3, "set at the refusal, decided again on a read or a boot id")
  const exited = state.slice(state.indexOf("function switchExited()"))
  const exitBody = exited.slice(0, exited.indexOf("\n  }\n"))
  assert.ok(/var flag = Model\.flagMemoryAtRefusal\(outcome, root\.bootId, root\.debug\)\s*if \(flag !== null\) root\.flagRecord = flag/.test(exitBody))
  assert.ok(exitBody.indexOf("Model.flagMemoryAtRefusal") < exitBody.indexOf("root.finish(outcome)"))
  assert.ok(/bootProc\.command = Model\.bootIdArgv\(\)/.test(state))
  assert.ok(/onStreamFinished: root\.bootId = Model\.parseBootId\(text\)/.test(state))
  // Read again with every debug read.
  const fn = state.slice(state.indexOf("function readDebug(stats, mounts, fuseConf)"))
  const body = fn.slice(0, fn.indexOf("\n  }\n"))
  assert.ok(body.indexOf("debugProc.running = true") < body.indexOf("root.readBootId()"))
  const req = state.slice(state.indexOf("function requestSwitch("))
  assert.ok(/flag: root\.flagRecord \}\) !== ""\)/.test(req.slice(0, req.indexOf("\n  }\n"))), "a request is refused while it holds")
})

// ---------------------------------------------------- manifest and layout

test("manifest: identity, version and the settings schema", () => {
  const m = JSON.parse(read("manifest.json"))
  assert.strictEqual(m.schemaVersion, 1)
  assert.strictEqual(m.id, "io.github.rsd.msi-mux")
  assert.strictEqual(m.id, M.PLUGIN_ID)
  assert.strictEqual(m.name, "MSI GPU MUX")
  assert.strictEqual(m.version, "0.2.17")
  assert.strictEqual(m.license, "MIT")
  assert.deepStrictEqual(m.kinds, ["bar-widget"])
  assert.deepStrictEqual(m.entryPoints, { barWidget: "BarWidget.qml" })
  // An empty binaryPath is auto (Model.binaryPathSetting).
  assert.deepStrictEqual(m.barWidget.defaults, { binaryPath: "", warnBeforeIntegrated: true })
  const schema = Object.fromEntries(m.barWidget.schema.map(s => [s.key, s]))
  assert.deepStrictEqual(Object.keys(schema), ["binaryPath", "warnBeforeIntegrated"])
  assert.strictEqual(schema.binaryPath.type, "path")
  assert.strictEqual(schema.binaryPath.defaultValue, "")
  for (const p of [M.USR_BINARY, M.OPT_BINARY]) assert.ok(schema.binaryPath.description.includes(p), "the description names " + p)
  assert.strictEqual(M.binaryPathSetting(schema.binaryPath.defaultValue), "")
  assert.strictEqual(schema.warnBeforeIntegrated.type, "boolean")
  assert.strictEqual(schema.warnBeforeIntegrated.defaultValue, true)
  const bar = qmlCode("BarWidget.qml")
  assert.ok(/moduleName: "io\.github\.rsd\.msi-mux"/.test(bar))
  // The widget's hardcoded ids are the manifest's.
  assert.strictEqual(/moduleName: "([^"]*)"/.exec(bar)[1], m.id)
  assert.strictEqual(/ipcTarget: "([^"]*)"/.exec(bar)[1], m.id)
  assert.ok(/root\.setting\("binaryPath", ""\)/.test(bar) && /root\.setting\("warnBeforeIntegrated", true\)/.test(bar))
})

// The files the plugin ships, listed one by one (tests/ included).
const SHIPPED = ["BarWidget.qml", "LICENSE", "Model.js", "MuxState.qml", "README.md", "manifest.json", "preview.png",
  "qmldir", "setup.sh", "tests/debug-read-test.sh", "tests/debug-read-text.js", "tests/env-file-test.sh",
  "tests/env-file-text.js", "tests/fixtures/debug-discrete.json", "tests/fixtures/fake-msi-mux-switch",
  "tests/fixtures/fake-msi-mux-switch-flood", "tests/fixtures/fake-msi-mux-switch-hang",
  ...["empty", "ext4-root", "fuse-ancestor", "fuse-exact", "fuseblk-folder", "malformed", "sibling", "space", "user-id"]
    .map(n => "tests/fixtures/mountinfo-" + n),
  ...["commented", "crlf", "empty", "indented", "inline-comment", "near-miss", "off", "on"].map(n => "tests/fixtures/fuse-conf-" + n),
  "tests/model-test.js", "tests/qmllint-check.js", "tests/run.sh", "tests/setup-test.sh"]

test("layout: every shipped file is there, none a symlink; tests/ holds only them", () => {
  for (const f of SHIPPED) {
    const p = path.join(pluginDir, f)
    assert.ok(fs.existsSync(p), "missing " + f)
    assert.ok(!fs.lstatSync(p).isSymbolicLink() && fs.lstatSync(p).isFile(), "not a plain file: " + f)
  }
  const walk = (dir) => fs.readdirSync(path.join(pluginDir, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(dir + "/" + e.name) : [dir + "/" + e.name])
  for (const f of walk("tests")) assert.ok(SHIPPED.includes(f), "unexpected file " + f)
  assert.ok(/Copyright \(c\) 2026 Raul Dias/.test(read("LICENSE")))
})

test("layout: no shipped text file names private notes or assistant tooling", () => {
  // Built from parts so this file does not match itself.
  const words = [["\\.pri", "vate\\b"], ["CLAU", "DE\\.md"], ["AGE", "NTS\\.md"], ["\\bCla", "ude\\b"], ["\\bChat", "GPT\\b"],
    ["\\bCo", "pilot\\b"], ["\\bLL", "Ms?\\b"], ["\\bA", "I[- ](assist|generat|tool|agent)"]]
    .map(([a, b]) => new RegExp(a + b, "i"))
  for (const f of SHIPPED.filter(f => !f.endsWith(".png"))) {
    const text = read(f)
    for (const w of words) assert.ok(!w.test(text), f + " matches " + w)
  }
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    fn()
    console.log("ok   " + name)
  } catch (e) {
    failed++
    console.log("FAIL " + name + "\n     " + String(e && e.message || e).split("\n").join("\n     "))
  }
}
console.log((tests.length - failed) + "/" + tests.length + " passed")
process.exit(failed ? 1 : 0)
