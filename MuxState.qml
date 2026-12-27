pragma Singleton
import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// The GPU MUX state every bar reads, and the only place a process is started
// for it. A bar surface exists per monitor, so BarWidget.qml exists once per
// output; the state is the same for all of them (qmldir declares this file a
// singleton, which is load-bearing: without it every property read off the
// name is undefined).
//
// What runs, and when (every command an argv array from Model.js):
//   - DMI read (Model.dmiArgv): once, when the first widget attaches.
//     Decides hidden / available / unavailable and the override flags
//     (Model.hardwareDecision).
//   - the gate read (Model.gateArgv): /etc/fuse.conf (bounded, sent back as
//     hex), stat of the binary and every directory above it, the mount
//     table (/proc/self/mountinfo, bounded) and the same stat again, in one
//     run: after the DMI read, when the binary path setting changes, on a
//     panel opening, before every debug read, and again right before a
//     switch (Model.ownershipVerdict, through Model.binaryVerdict, which
//     also refuses user_allow_other turned on in fuse.conf or a fuse.conf
//     that could not be checked, a FUSE or user_id mount on the binary's
//     way, and a read whose two stats differ). Which binary: the path set
//     in the settings, gated alone; with none set (auto), the status read
//     gates Model.USR_BINARY first and, only when that read says nothing is
//     there (Model.autoChoice), Model.OPT_BINARY in a second run. binaryPath
//     becomes the chosen path together with that path's own gate result, so
//     the binary run is always the one that just passed; the switch gates
//     binaryPath again and does not choose anew. A path under a user mount
//     is refused by its prefix and never stat'd (Model.statusGateArgv).
//     Every gate run is under `timeout` (Model.GATE_RUN_S, then KILL to its
//     process group, the stat included); a run it ended clears the status,
//     which says why (Model.gateTimeoutVerdict), and so does a status run
//     that could not be started (Model.gateStartFailedVerdict). Each status
//     run is a process of its own (gateRun) with Model.GATE_TIMEOUT_MS
//     (gateWatchdog) as the backstop: then the status is cleared the same
//     way and the run is stopped and abandoned whether or not it ever ends;
//     its end is never taken (Model.gateEndTaken), and the next read, from
//     a panel opening or a new setting, starts at once. A new setting
//     abandons a run still going the same way.
//   - the read-only state read, `<binary> --debug --json [flags]` as the
//     user (Model.debugReadArgv): only at the end of a gate read
//     (checkBinary), on available hardware, and only if that read passes the
//     same ownership gate as the switch; otherwise the binary is never run
//     and no earlier read's state is kept. With each read, the boot id
//     (Model.bootIdArgv), for the remembered leftover flag and staged
//     switch. A read asked for while another runs or a switch is being
//     checked, and the read after each switch, start a new gate read first.
//     Never on a timer: the mode changes only at a boot. Bounded:
//     under a timeout, and at most Model.DEBUG_MAX_BYTES of each stream is
//     read (Model.DEBUG_SCRIPT).
//   - AC (Model.acArgv): at startup, on a panel opening, every
//     Model.AC_POLL_MS only while a panel is open, and right before a switch.
//   - `pgrep -x msi-mux-switch` (Model.pgrepArgv): right before a switch,
//     once no debug read of this plugin's is running; any msi-mux-switch
//     already running (a switch from a shell instance left behind by a
//     reload, or one started by hand) refuses the switch.
//   - the switch, `pkexec --disable-internal-agent <binary> <mode> --json
//     [flags]` (Model.switchArgv): only from requestSwitch, after the user
//     confirmed, and only when the fresh stat, AC read and pgrep all pass.
//     Those checks get Model.CHECK_TIMEOUT_MS (checkWatchdog); then the
//     switch is refused and nothing runs. One at a time. stdout and stderr
//     are read in raw chunks, cut into capped lines (Model.splitChunk) and
//     folded in by Model.applySwitchLine.
//   - the env file (~/.config/uwsm/env.d/90-msi-mux-gpu): read with a
//     bounded read that refuses anything but a regular file, under the
//     same `timeout` as a change (Model.envReadArgv; one that did not end
//     in time or could not start shows no choice and says the file could
//     not be read, and which of the two, Model.envReadOutcome), with
//     Model.ENV_TIMEOUT_MS (envReadWatchdog) as its backstop: a read still
//     running then is stopped and no longer waited for (shown as not read,
//     Model.envReadLostOutcome); its end is never parsed (envReadRuns), and
//     a read asked for meanwhile runs once it has ended; written only from
//     setEnvChoice
//     (Model.envWriteArgv: ~/.config/uwsm and env.d created when missing,
//     and refused unless each is a real directory owned by the user and
//     not writable by group or others (the panel says which and how to fix
//     it, Model.envWriteErrorText); the text of Model.envFileText written
//     with O_EXCL into a new file in a private `mktemp -d` folder in env.d
//     (Model.ENV_STAGE_TEMPLATE), renamed over it with `mv -fT`, the staged
//     file and folder removed on failure; earlier builds' fixed temporary
//     names Model.ENV_OLD_TEMP_NAME and Model.ENV_LEGACY_TEMP_NAME removed
//     too), removed with `rm -f` (never recursive; also those two names,
//     Model.envRemoveArgv) only on Auto, under the same folder checks
//     (Model.envRemoveErrorText; a missing folder: nothing to remove).
//     Staging a mode never touches it: the choice survives a mode round
//     trip (the file acts only in MSHybrid). One change at a time; a choice
//     made while one runs is applied after it (the latest wins); after
//     each, the file is read back and the dropdown follows what is on disk.
//     Each change runs under `timeout` (Model.ENV_RUN_S, then KILL to its
//     process group); one it ended says so (Model.envTimeoutText: the file
//     may or may not have changed, so only the read back tells), drops a
//     choice queued behind it, and the file is read back. Model.ENV_TIMEOUT_MS
//     (envWatchdog) is the backstop: a change still running then is stopped
//     and no longer waited for (envBusy released, Model.envStuckText); its
//     end is never taken (envRuns), only the file read again, and a pick
//     made before it ends is refused (Model.ENV_ENDING_TEXT; once it has
//     ended, Model.envLateEndError). A change that could not be started
//     says so (Model.envStartFailedText). No other file is read for
//     writing, renamed or touched.
//
// Deadlines: the gate (above), the debug read (its timeout), the switch's
// checks (checkWatchdog) and the env file's read, write and removal (each
// its `timeout`, then envReadWatchdog or envWatchdog, above) have one. dmiProc, bootProc and acProc have none: they read fixed /sys and
// /proc files, which do not hang on a mount. The switch has none either: it
// waits on the user's polkit authentication.
Singleton {
  id: root

  readonly property string home: Model.cleanHome(Quickshell.env("HOME"))
  readonly property string pluginDir: Model.pluginDirFromUrl(Qt.resolvedUrl("manifest.json"))
  readonly property string envFilePath: Model.envFilePath(root.home)

  // The widget's setting (Model.binaryPathSetting: "" is auto), and the
  // binary the last finished status read chose and gated: the setting when
  // one is set, else Model.USR_BINARY or Model.OPT_BINARY; "" until an
  // auto read has chosen.
  property string binarySetting: ""
  property string binaryPath: ""

  // DMI and the hardware decision.
  property bool dmiRead: false
  property var dmi: ({ vendor: "", model: "", board: "", bios: "" })
  readonly property var hardware: Model.hardwareDecision(root.dmi)
  readonly property bool hidden: !root.dmiRead || root.hardware.state === "hidden"

  // The last gate read (stat, the mount table's text and fuse.conf,
  // Model.parseGateRead) and what it means. gateStop is the status when the
  // last gate run did not finish in time (Model.gateTimeoutVerdict) or could
  // not be started (Model.gateStartFailedVerdict), null otherwise; it holds
  // until a later run ends.
  property bool statRead: false
  property var stats: ({})
  property var mounts: null
  property var fuseConf: null
  property var gateStop: null
  readonly property var ownership: root.gateStop !== null ? root.gateStop
    : root.statRead
    ? Model.binaryVerdict(root.binarySetting, root.binaryPath, root.stats, root.mounts, root.fuseConf)
    : { ok: false, kind: "", reason: "Checking the backend…" }
  // No debug read can run: the hardware is not validated, or the last stat
  // refused the binary (the panel shows the mode as unknown).
  readonly property bool debugBlocked: root.hardware.state === "unavailable" || (root.statRead && !root.ownership.ok)

  // Why switching is impossible ("" when it is not): the hardware first,
  // then the binary.
  readonly property string unavailableReason: root.hardware.state === "unavailable" ? root.hardware.reason
    : (root.ownership.ok ? "" : root.ownership.reason)
  readonly property bool available: root.dmiRead && root.hardware.state === "available" && root.ownership.ok
  readonly property bool canSetUp: root.hardware.state === "available" && Model.setupHelps(root.ownership, root.binaryPath)
    && root.pluginDir !== ""

  // The last debug read (Model.parseDebugRead); empty while the binary is
  // refused.
  property var debug: Model.emptyDebug()

  // The boot id read with the last debug read ("" when it could not be),
  // and the leftover firmware flag remembered from a refusal
  // (Model.flagMemoryAtRefusal), or null. Every new debug read or boot id
  // decides again whether it still holds (Model.flagMemoryAfterRead), so an
  // emptied read (a refused gate) drops it too.
  // stagedRecord is the last switch that succeeded
  // (Model.stagedMemoryAtSuccess), or null: only a boot id that differs or
  // cannot be read drops it (Model.stagedMemoryAfterBoot), never a debug
  // read, which may be one from before the switch.
  property string bootId: ""
  property var flagRecord: null
  onDebugChanged: root.flagRecord = Model.flagMemoryAfterRead(root.flagRecord, root.bootId, root.debug)
  property var stagedRecord: null
  onBootIdChanged: {
    root.flagRecord = Model.flagMemoryAfterRead(root.flagRecord, root.bootId, root.debug)
    root.stagedRecord = Model.stagedMemoryAfterBoot(root.stagedRecord, root.bootId)
  }

  // AC: true, false or null (unknown).
  property var ac: null

  // The switch: "" idle, "checking" (fresh stat and AC), "running".
  property string phase: ""
  property string switchMode: ""
  // Model.selectionKind when the switch was asked for: it words a refusal,
  // and a status read that fails meanwhile must not change it.
  property string switchSelection: ""
  property var switchOwner: null
  property var switchRun: Model.newSwitchRun()
  // The last finished switch (Model.switchOutcome) and whose it was.
  property var outcome: null
  property var outcomeOwner: null
  property int outcomes: 0
  readonly property bool busy: root.phase !== ""

  // The env file's state for the dropdown (Model.envChoiceFromFile), and
  // whether it was changed this session (then the panel says log out).
  property string envChoice: "auto"
  property bool envChanged: false
  property string envError: ""
  // A write or remove in flight, and the choice asked for meanwhile ("" for
  // none).
  property bool envBusy: false
  property string envQueued: ""
  // Numbers each change, and each one envWatchdog stopped waiting for, so
  // only the newest one's end is taken.
  property int envRuns: 0
  // The env read's run number: bumped by each read and by envReadWatchdog,
  // so the end of a read no longer waited for is never taken.
  property int envReadRuns: 0

  property var attached: []
  property var openPanels: []
  property bool started: false

  signal switchFinished(var owner, var outcome)
  // The env file was read back and envChoice set from it, changed or not:
  // the dropdown follows it, so a failed pick does not stay shown.
  signal envRead()

  // ------------------------------------------------------------ attachment

  function attach(owner, path) {
    if (root.attached.indexOf(owner) === -1) root.attached = root.attached.concat([owner])
    root.setBinaryPath(path)
    if (!root.started) {
      root.started = true
      startDelay.restart()
    }
  }

  function detach(owner) {
    root.attached = root.attached.filter(function(o) { return o !== owner })
    root.releaseOpen(owner)
  }

  // A new setting drops what the last one chose: a set path is the binary
  // at once; in auto none is until the status read chose one. A gate run
  // still going (perhaps hung on the old path) is abandoned, so the new
  // setting is read at once.
  function setBinaryPath(path) {
    var p = Model.binaryPathSetting(path)
    if (p === root.binarySetting) return
    root.binarySetting = p
    root.binaryPath = p
    root.abandonGate()
    root.gateStop = null
    root.statRead = false
    root.stats = ({})
    root.mounts = null
    root.fuseConf = null
    root.debug = Model.emptyDebug()
    if (root.started && !startDelay.running) root.checkBinary()
  }

  // A panel opening: everything is read again.
  function holdOpen(owner) {
    if (root.openPanels.indexOf(owner) === -1) root.openPanels = root.openPanels.concat([owner])
    if (!root.dmiRead) root.readDmi()
    else root.checkBinary()
    root.readAc()
    root.rereadEnv()
  }

  // The last switch's result, once seen: a panel opening clears it (except
  // the one that reopens itself to show it).
  function clearOutcome() {
    root.outcome = null
    root.outcomeOwner = null
  }

  function releaseOpen(owner) {
    root.openPanels = root.openPanels.filter(function(o) { return o !== owner })
  }

  // The bar hands a widget its settings right after it completes; the first
  // reads wait for them so they never run against the default by mistake.
  Timer {
    id: startDelay
    interval: 250
    repeat: false
    onTriggered: {
      root.readDmi()
      root.readAc()
    }
  }

  // ------------------------------------------------------------------ reads

  function readDmi() {
    if (dmiProc.running) return
    dmiProc.command = Model.dmiArgv()
    dmiProc.running = true
  }

  Process {
    id: dmiProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var parsed = Model.parseDmi(text)
        if (parsed) root.dmi = parsed
        root.dmiRead = true
        root.checkBinary()
      }
    }
  }

  property bool statAgain: false
  // The status gate run going on (a gateRun object), null when none is: a
  // run stopped by its deadline or superseded no longer counts, even while
  // its process lingers.
  property var gateProc: null
  // Numbers each status gate run, and each one abandoned, so only the
  // newest one's end is taken (Model.gateEndTaken).
  property int statRuns: 0

  function checkBinary() {
    if (!root.dmiRead || root.hardware.state !== "available") return
    if (root.gateProc !== null) { root.statAgain = true; return }
    root.gateCandidate(Model.firstCandidate(root.binarySetting))
  }

  // One status gate run on `path`, a candidate for the current setting, in
  // a process of its own (gateRun), so a run that never ends cannot hold
  // the next one. A path refused by its prefix (a user mount) or invalid is
  // never stat'd (Model.statusGateArgv): an empty read gives its refusal.
  function gateCandidate(path) {
    var argv = Model.statusGateArgv(path)
    if (argv.length === 0) {
      root.chosen(path, { stats: ({}), mounts: null, fuseConf: null })
      return
    }
    root.gateProc = gateRun.createObject(root, { owner: root, path: path, setting: root.binarySetting, run: ++root.statRuns,
      command: argv })
    gateWatchdog.restart()
    root.gateProc.running = true
  }

  // Stops the run going on, if any, and takes nothing from it, however late
  // it ends: the stop is a TERM to its timeout, which ends the whole run
  // (KILL a second later), but the next run does not wait for that. A read
  // asked for meanwhile is dropped with it.
  function abandonGate() {
    gateWatchdog.stop()
    var p = root.gateProc
    root.gateProc = null
    root.statAgain = false
    root.statRuns++
    if (p === null) return
    p.running = false
    root.freeGate(p)
  }

  // A run's object is freed only once its process exited (freeing a running
  // one would wait for it), and once.
  function freeGate(p) {
    if (p.freed || !p.exited) return
    p.freed = true
    p.destroy()
  }

  // The chosen path and its own gate read, set together; what was read for
  // another path is dropped only when the path changes, so a read again of
  // the same binary does not flash "Checking the backend…".
  function chosen(path, gate) {
    if (path !== root.binaryPath) {
      root.binaryPath = path
      root.debug = Model.emptyDebug()
    }
    root.gateStop = null
    root.mounts = gate.mounts
    root.fuseConf = gate.fuseConf
    root.stats = gate.stats
    root.statRead = true
    root.readDebug(root.stats, root.mounts, root.fuseConf)
  }

  // The status read stopped without a read: `verdict` is why. The earlier
  // status and mode are dropped.
  function gateStopped(verdict) {
    root.gateStop = verdict
    root.stats = ({})
    root.mounts = null
    root.fuseConf = null
    root.statRead = true
    root.debug = Model.emptyDebug()
  }

  // A gate run is over once both its output and its exit are in, in either
  // order (a run that could not be started has neither: it is over at
  // once). An abandoned run's end is dropped (and its object freed once its
  // process exited). A run its timeout ended (Model.gateRunTimedOut) or that
  // could not be started (no started signal, or timeout could not run bash:
  // Model.gateRunNotStarted) stops the status (gateStopped). Then a newer read
  // asked for meanwhile starts again; in auto a missing first candidate
  // leads to the second (Model.autoChoice).
  function gateEnded(p) {
    if (p !== root.gateProc) {
      root.freeGate(p)
      return
    }
    if (!p.exited || (p.started && !p.outDone)) return
    gateWatchdog.stop()
    root.gateProc = null
    var path = p.path, setting = p.setting, run = p.run, out = p.out
    var stop = !p.started || Model.gateRunNotStarted(p.exitCode, p.exitStatus) ? Model.gateStartFailedVerdict(path)
      : Model.gateRunTimedOut(p.exitCode, p.exitStatus) ? Model.gateTimeoutVerdict(path) : null
    root.freeGate(p)
    if (!Model.gateEndTaken(run, setting, root.statRuns, root.binarySetting)) return
    if (stop !== null) root.gateStopped(stop)
    if (root.statAgain) {
      root.statAgain = false
      root.checkBinary()
      return
    }
    if (stop !== null) return
    var gate = Model.parseGateRead(out)
    var next = Model.autoChoice(setting, path, gate)
    if (next !== "") {
      root.gateCandidate(next)
      return
    }
    root.chosen(path, gate)
  }

  // The backstop: a gate run its timeout did not end within
  // Model.GATE_TIMEOUT_MS. The status is cleared and says why (gateStopped)
  // before the run is stopped and abandoned, so a run that ends as it is
  // stopped changes nothing. Only a later read (a panel opening, a new
  // setting) starts a new run.
  Timer {
    id: gateWatchdog
    interval: Model.GATE_TIMEOUT_MS
    repeat: false
    onTriggered: {
      var p = root.gateProc
      if (p === null) return
      root.gateStopped(Model.gateTimeoutVerdict(p.path))
      root.abandonGate()
    }
  }

  Component {
    id: gateRun
    Process {
      id: gp
      // MuxState itself, handed over at creation: what a run reports to.
      property var owner: null
      property string path: ""
      property string setting: ""
      property int run: 0
      property string out: ""
      property bool outDone: false
      property bool started: false
      property bool exited: false
      property int exitCode: -1
      property int exitStatus: -1
      property bool freed: false
      stdout: StdioCollector {
        waitForEnd: true
        onStreamFinished: {
          gp.out = text
          gp.outDone = true
          gp.owner.gateEnded(gp)
        }
      }
      onStarted: gp.started = true
      onExited: function(exitCode, exitStatus) {
        gp.exitCode = exitCode
        gp.exitStatus = exitStatus
      }
      // Also reached when the process could not be started: Quickshell then
      // sends neither started, exited nor a stream end.
      onRunningChanged: {
        if (gp.running) return
        gp.exited = true
        gp.owner.gateEnded(gp)
      }
    }
  }

  property bool debugAgain: false
  // Numbers each debug read, so the end of one cannot be taken for the end
  // of the next one started meanwhile.
  property int debugRuns: 0

  // Called only by the gate read that just finished, with its result: the
  // binary runs only if that read passes the switch's ownership gate
  // (Model.debugReadArgv). A read that has to wait is asked for again
  // through checkBinary, so it too follows a fresh gate read.
  function readDebug(stats, mounts, fuseConf) {
    if (root.hardware.state !== "available") return
    var argv = Model.debugReadArgv(root.binaryPath, stats, mounts, fuseConf, root.hardware.flags)
    if (argv.length === 0) {
      root.debug = Model.emptyDebug()
      return
    }
    // Not while a switch is being checked: pgrep must not see this plugin's
    // own debug read (finish() reads again).
    if (debugProc.running || root.phase === "checking") { root.debugAgain = true; return }
    debugProc.path = root.binaryPath
    debugProc.run = ++root.debugRuns
    debugProc.out = ""
    debugProc.err = ""
    debugProc.outDone = false
    debugProc.errDone = false
    debugProc.exitCode = -1
    debugProc.exited = false
    debugProc.command = argv
    debugProc.running = true
    root.readBootId()
  }

  // Cheap, and within one shell process it does not change: belt and braces
  // for the remembered flag and the staged switch, which a new boot drops.
  function readBootId() {
    if (bootProc.running) return
    bootProc.command = Model.bootIdArgv()
    bootProc.running = true
  }

  Process {
    id: bootProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.bootId = Model.parseBootId(text)
    }
  }

  // Finished only when both streams and the exit status are in, in whatever
  // order they arrive. Dropped if a stat since refused the binary, and so is
  // any earlier read (debugBlocked is then true).
  function finishDebug() {
    if (!debugProc.outDone || !debugProc.errDone || !debugProc.exited) return
    if (debugProc.path !== root.binaryPath) return
    if (!root.ownership.ok) { root.debug = Model.emptyDebug(); return }
    root.debug = Model.parseDebugRead(debugProc.out, debugProc.err, debugProc.exitCode)
  }

  Process {
    id: debugProc
    property string path: ""
    property int run: 0
    property string out: ""
    property string err: ""
    property bool outDone: false
    property bool errDone: false
    property bool exited: false
    property int exitCode: -1
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        debugProc.out = text
        debugProc.outDone = true
        root.finishDebug()
      }
    }
    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        debugProc.err = text
        debugProc.errDone = true
        root.finishDebug()
      }
    }
    onExited: function(exitCode, exitStatus) { debugProc.exitCode = exitCode }
    // Also reached when the binary could not be started (no exited signal):
    // the exit status is then -1, which reads as a failure. Handled a turn
    // later, and only if no other read started meanwhile (that one's own end
    // is handled the same way).
    onRunningChanged: {
      if (debugProc.running) return
      var run = debugProc.run
      Qt.callLater(function() {
        if (debugProc.run !== run || debugProc.running) return
        debugProc.exited = true
        root.finishDebug()
        if (root.pgrepWaiting) {
          root.pgrepWaiting = false
          checkRunning.running = true
        }
        if (!root.debugAgain || root.phase === "checking") return
        root.debugAgain = false
        root.checkBinary()
      })
    }
  }

  function readAc() {
    if (acProc.running) return
    acProc.command = Model.acArgv()
    acProc.running = true
  }

  Process {
    id: acProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.ac = Model.parseAc(text)
    }
  }

  Timer {
    interval: Model.AC_POLL_MS
    running: root.openPanels.length > 0
    repeat: true
    onTriggered: root.readAc()
  }

  // ----------------------------------------------------------------- switch

  // Asked by a widget after its confirmation dialog. The ownership and AC
  // checks run again first (checkStat, checkAc), and pgrep looks for an
  // msi-mux-switch already running (checkRunning, started once this plugin's
  // own debug read is over); the switch starts only if all pass
  // (startSwitch).
  property bool pgrepWaiting: false

  function requestSwitch(owner, mode) {
    if (root.busy || !Model.isMode(mode)) return false
    // A check stopped by the watchdog may take a moment to end: refused,
    // and the panel says so (Model.checksEndingProblem). A check that
    // ignores TERM keeps this refusal up until it ends (accepted).
    var ending = Model.checksEndingProblem(checkStat.running || checkAc.running || checkRunning.running)
    if (ending !== "") {
      root.switchOwner = owner
      root.refused(ending)
      return false
    }
    if (Model.switchBlocker({ unavailableReason: root.unavailableReason, debug: root.debug, busy: false, ac: root.ac,
        flag: root.flagRecord }) !== "")
      return false
    // The status read's own gate (Model.statusGateArgv), so a path it never
    // stats (under a user mount) is not stat'd here either. Such a path, or
    // an invalid one, has no argv: its verdict refuses at once. (The status
    // read refused it already, so switchBlocker stops it above; this keeps
    // an empty argv from ever reaching checkStat.)
    var argv = Model.statusGateArgv(root.binaryPath)
    if (argv.length === 0) {
      root.switchOwner = owner
      root.refused(Model.binaryVerdict(root.binarySetting, root.binaryPath, ({}), null, null).reason + " Nothing was run.")
      return false
    }
    root.phase = "checking"
    root.switchMode = mode
    root.switchSelection = Model.selectionKind({ debug: root.debug, staged: root.stagedRecord })
    root.switchOwner = owner
    root.switchRun = Model.newSwitchRun()
    root.outcome = null
    checkStat.result = null
    checkStat.out = ""
    checkStat.outDone = false
    checkStat.exited = false
    checkStat.exitCode = -1
    checkStat.exitStatus = -1
    checkAc.result = undefined
    checkRunning.result = undefined
    checkStat.command = argv
    checkStat.path = root.binaryPath
    checkAc.command = Model.acArgv()
    checkRunning.command = Model.pgrepArgv()
    checkStat.running = true
    checkAc.running = true
    if (debugProc.running) root.pgrepWaiting = true
    else checkRunning.running = true
    checkWatchdog.restart()
    return true
  }

  // A check that does not end (a hung stat or pgrep, or a debug read that
  // outlives its timeout) refuses the switch instead of leaving it
  // "checking"; the checks still running are stopped.
  Timer {
    id: checkWatchdog
    interval: Model.CHECK_TIMEOUT_MS
    repeat: false
    onTriggered: {
      if (root.phase !== "checking") return
      // Refused first, so a check that ends as it is stopped finds the
      // phase over and starts nothing.
      root.refused(Model.CHECK_TIMEOUT_TEXT)
      checkStat.running = false
      checkAc.running = false
      checkRunning.running = false
    }
  }

  function finish(outcome) {
    var owner = root.switchOwner
    checkWatchdog.stop()
    root.pgrepWaiting = false
    root.phase = ""
    root.switchOwner = null
    root.outcome = outcome
    root.outcomeOwner = owner
    root.outcomes++
    root.switchFinished(owner, outcome)
    // A debug read asked for while the switch was checked, or after it ran
    // (switchExited): a new stat first, then the read.
    if (root.debugAgain && !debugProc.running) {
      root.debugAgain = false
      root.checkBinary()
    }
  }

  function refused(reason) {
    root.finish({ kind: "error", message: reason, warning: "", offerShutdown: false })
  }

  function startSwitch() {
    if (root.phase !== "checking" || checkStat.result === null || checkAc.result === undefined
        || checkRunning.result === undefined) return
    if (checkStat.path !== root.binaryPath) return root.refused("The binary path changed; nothing was run.")
    // The fresh gate read becomes the last one, so a refusal also blocks the
    // debug read (debugBlocked) and drops the earlier read: its mode came
    // from a binary no longer trusted.
    var gate = checkStat.result
    // The stat's own timeout ended it (Model.gateArgv): the status stops as
    // a status read's would.
    if (gate.timedOut === true) {
      root.gateStopped(Model.gateTimeoutVerdict(checkStat.path))
      return root.refused(Model.gateTimeoutText(checkStat.path) + " Nothing was run.")
    }
    // Its timeout could not run bash: the status stops as a status read's would.
    if (gate.notStarted === true) {
      var unstarted = Model.gateStartFailedVerdict(checkStat.path)
      root.gateStopped(unstarted)
      return root.refused(unstarted.reason + " Nothing was run.")
    }
    root.mounts = gate.mounts
    root.fuseConf = gate.fuseConf
    root.stats = gate.stats
    var verdict = Model.binaryVerdict(root.binarySetting, root.binaryPath, gate.stats, gate.mounts, gate.fuseConf)
    if (!verdict.ok) {
      root.debug = Model.emptyDebug()
      return root.refused(verdict.reason + " Nothing was run.")
    }
    root.ac = checkAc.result
    if (checkAc.result !== true) return root.refused(Model.acText(checkAc.result))
    var running = Model.runningProblem(checkRunning.result)
    if (running !== "") return root.refused(running)
    var argv = Model.switchArgv(root.binaryPath, root.switchMode, root.hardware.flags)
    if (argv.length === 0 || root.hardware.state !== "available") return root.refused("The switch could not be prepared.")
    checkWatchdog.stop()
    root.phase = "running"
    switchProc.exitCode = -1
    switchProc.command = argv
    switchProc.stdoutBuf = Model.newLineBuffer()
    switchProc.stderrBuf = Model.newLineBuffer()
    switchProc.running = true
  }

  // The fresh gate read, taken once both its output and its exit are in:
  // a read its timeout ended is { timedOut: true }, one whose timeout could
  // not run bash (Model.gateRunNotStarted) { notStarted: true }, else
  // Model.parseGateRead. One whose timeout could not be started gives
  // neither; the checks' watchdog then refuses the switch.
  function checkStatEnded() {
    if (!checkStat.outDone || !checkStat.exited || checkStat.result !== null) return
    checkStat.result = Model.gateRunTimedOut(checkStat.exitCode, checkStat.exitStatus) ? { timedOut: true }
      : Model.gateRunNotStarted(checkStat.exitCode, checkStat.exitStatus) ? { notStarted: true }
      : Model.parseGateRead(checkStat.out)
    root.startSwitch()
  }

  Process {
    id: checkStat
    property string path: ""
    property var result: null
    property string out: ""
    property bool outDone: false
    property bool exited: false
    property int exitCode: -1
    property int exitStatus: -1
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        checkStat.out = text
        checkStat.outDone = true
        root.checkStatEnded()
      }
    }
    onExited: function(exitCode, exitStatus) {
      checkStat.exitCode = exitCode
      checkStat.exitStatus = exitStatus
    }
    onRunningChanged: {
      if (checkStat.running) return
      checkStat.exited = true
      root.checkStatEnded()
    }
  }

  Process {
    id: checkAc
    property var result: undefined
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        checkAc.result = Model.parseAc(text)
        root.startSwitch()
      }
    }
  }

  // pgrep's exit status (1: none running); -1 when it could not start.
  Process {
    id: checkRunning
    property var result: undefined
    property int exitCode: -1
    onExited: function(exitCode, exitStatus) { checkRunning.exitCode = exitCode }
    onRunningChanged: {
      if (checkRunning.running) { checkRunning.exitCode = -1; return }
      Qt.callLater(function() {
        checkRunning.result = checkRunning.exitCode
        root.startSwitch()
      })
    }
  }

  function ingest(line) {
    root.switchRun = Model.applySwitchLine(root.switchRun, line)
  }

  // Handled a turn after the process stopped (callLater), so the lines
  // still buffered at its exit are folded in first.
  function switchExited() {
    if (root.phase !== "running") return
    // A last line without "\n" is still in its buffer.
    var tail = Model.flushLine(switchProc.stdoutBuf)
    if (tail !== null) root.ingest(tail)
    tail = Model.flushLine(switchProc.stderrBuf)
    if (tail !== null) root.ingest(tail)
    var outcome = Model.switchOutcome(root.switchRun, switchProc.exitCode, root.switchMode, root.switchSelection)
    // The leftover-flag refusal is remembered past the panel clearing the
    // outcome; the read after the switch keeps or drops it.
    var flag = Model.flagMemoryAtRefusal(outcome, root.bootId, root.debug)
    if (flag !== null) root.flagRecord = flag
    // A success is remembered too, for as long as this boot.
    var staged = Model.stagedMemoryAtSuccess(outcome, root.bootId, root.switchMode)
    if (staged !== null) root.stagedRecord = staged
    // The mode is read again after the switch, through finish.
    root.debugAgain = true
    root.finish(outcome)
  }

  Process {
    id: switchProc
    property int exitCode: -1
    property var stdoutBuf: Model.newLineBuffer()
    property var stderrBuf: Model.newLineBuffer()
    // Raw chunks, cut into lines by the model, so a line that never ends
    // stays bounded (Model.splitChunk).
    stdout: SplitParser {
      splitMarker: ""
      onRead: function(data) {
        Model.splitChunk(switchProc.stdoutBuf, data).forEach(function(line) { root.ingest(line) })
      }
    }
    stderr: SplitParser {
      splitMarker: ""
      onRead: function(data) {
        Model.splitChunk(switchProc.stderrBuf, data).forEach(function(line) { root.ingest(line) })
      }
    }
    onExited: function(exitCode, exitStatus) { switchProc.exitCode = exitCode }
    // Also reached when pkexec could not be started (exit status stays -1).
    onRunningChanged: if (!switchProc.running) Qt.callLater(root.switchExited)
  }

  // --------------------------------------------------------------- env file

  // The read is bounded in size and time and never follows a link or opens
  // a FIFO (Model.envReadArgv); its answer is the dropdown's value. One at a
  // time: a read asked for before the last one's end was taken runs after
  // it, and the earlier one's answer is dropped. So does one asked for while
  // a read envReadWatchdog stopped waiting for has not ended yet.
  function rereadEnv() {
    var argv = Model.envReadArgv(root.home)
    if (argv.length === 0) return
    if (envReadProc.reading || envReadProc.lost) { envReadProc.again = true; return }
    envReadProc.reading = true
    envReadProc.run = ++root.envReadRuns
    envReadProc.out = ""
    envReadProc.outDone = false
    envReadProc.started = false
    envReadProc.exited = false
    envReadProc.exitCode = -1
    envReadProc.exitStatus = -1
    envReadProc.command = argv
    envReadWatchdog.restart()
    envReadProc.running = true
  }

  // A read is over once both its output and its exit are in, in either
  // order (one that could not be started has neither). The end of a read
  // envReadWatchdog stopped waiting for is never parsed: only a read asked
  // for meanwhile then runs. A newer read asked for meanwhile runs instead
  // of taking it, and none is taken while a change runs (its own read back
  // follows). Model.envReadOutcome: the dropdown's value and the panel's
  // text; one its timeout ended is never parsed.
  function envReadEnded() {
    if (!envReadProc.exited || (envReadProc.started && !envReadProc.outDone)) return
    if (envReadProc.lost) {
      envReadProc.lost = false
      if (envReadProc.again) {
        envReadProc.again = false
        Qt.callLater(root.rereadEnv)
      }
      return
    }
    if (!envReadProc.reading || envReadProc.run !== root.envReadRuns) return
    envReadProc.reading = false
    envReadWatchdog.stop()
    if (envReadProc.again) {
      envReadProc.again = false
      Qt.callLater(root.rereadEnv)
      return
    }
    if (root.envBusy) return
    var r = Model.envReadOutcome(root.envError, root.envFilePath, envReadProc.started, envReadProc.exitCode,
      envReadProc.exitStatus, envReadProc.out, envProc.running)
    root.envError = r.error
    root.envChoice = r.choice
    root.envRead()
  }

  // The read's backstop: a read its timeout did not end within
  // Model.ENV_TIMEOUT_MS. It is no longer waited for (its number dropped
  // first, so its end is never parsed and never overwrites newer state),
  // `reading` is released, and the dropdown shows no choice with the
  // unread text (Model.envReadLostOutcome; not while a change runs, whose
  // own read back follows). A read asked for meanwhile, or later, runs once
  // it has ended.
  Timer {
    id: envReadWatchdog
    interval: Model.ENV_TIMEOUT_MS
    repeat: false
    onTriggered: {
      if (!envReadProc.reading || envReadProc.run !== root.envReadRuns) return
      root.envReadRuns++
      envReadProc.reading = false
      envReadProc.lost = true
      envReadProc.running = false
      if (root.envBusy) return
      var r = Model.envReadLostOutcome(root.envError, root.envFilePath, envProc.running)
      root.envError = r.error
      root.envChoice = r.choice
      root.envRead()
    }
  }

  Process {
    id: envReadProc
    property bool reading: false
    property bool lost: false
    property int run: 0
    property bool again: false
    property string out: ""
    property bool outDone: false
    property bool started: false
    property bool exited: false
    property int exitCode: -1
    property int exitStatus: -1
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        envReadProc.out = text
        envReadProc.outDone = true
        root.envReadEnded()
      }
    }
    onStarted: envReadProc.started = true
    onExited: function(exitCode, exitStatus) {
      envReadProc.exitCode = exitCode
      envReadProc.exitStatus = exitStatus
    }
    // Also reached when the read could not be started.
    onRunningChanged: {
      if (envReadProc.running) return
      envReadProc.exited = true
      root.envReadEnded()
    }
  }

  // Auto removes the file; Intel or RTX writes it. While a change runs, the
  // latest choice waits and is applied after it. envError is cleared only by
  // a choice that starts at once; a queued one leaves the earlier error
  // shown, and replaces it only if it fails too. While a change envWatchdog
  // stopped waiting for has not ended, a pick is refused and the file read
  // back, so the dropdown shows what is on disk.
  function setEnvChoice(value) {
    if (!Model.isEnvChoice(value) || root.envFilePath === "") return
    if (root.envBusy) {
      root.envQueued = value
      root.envChanged = true
      return
    }
    if (envProc.running) {
      root.envError = Model.ENV_ENDING_TEXT
      root.rereadEnv()
      return
    }
    if (value === root.envChoice) return
    root.envError = ""
    root.startEnv(value)
  }

  function startEnv(value) {
    var argv = value === "auto" ? Model.envRemoveArgv(root.home) : Model.envWriteArgv(root.home, value)
    if (argv.length === 0) return
    root.envChanged = true
    root.envBusy = true
    envProc.value = value
    envProc.run = ++root.envRuns
    envProc.timedOut = false
    envProc.started = false
    envProc.exitCode = -1
    envProc.exitStatus = -1
    envProc.command = argv
    envWatchdog.restart()
    envProc.running = true
  }

  // A change finished: the next queued choice, or the file read back. One
  // its timeout stopped, or that could not be started, drops the queued
  // choice (it would only fail the same way); one that could not be started
  // says so. The end of a change envWatchdog stopped waiting for is not
  // taken: its texts, which no longer hold, give way to a neutral one
  // (Model.envLateEndError; a newer text stays) and the file is read again,
  // since it may have changed meanwhile.
  function envDone(run) {
    if (run !== root.envRuns) {
      root.envError = Model.envLateEndError(root.envError, root.envFilePath)
      root.rereadEnv()
      return
    }
    envWatchdog.stop()
    var done = envProc.value
    root.envBusy = false
    var unstarted = !envProc.started || Model.gateRunNotStarted(envProc.exitCode, envProc.exitStatus)
    if (unstarted) root.envError = Model.envStartFailedText(root.envFilePath, done === "auto")
    var next = envProc.timedOut || unstarted ? "" : root.envQueued
    root.envQueued = ""
    if (next !== "" && next !== done) {
      root.startEnv(next)
      return
    }
    root.rereadEnv()
  }

  // The backstop: a change its timeout did not end within
  // Model.ENV_TIMEOUT_MS. It is no longer waited for (its number dropped
  // first, so an end as it is stopped is not taken), the panel says so, the
  // queued choice is dropped and the file is read back. A change that has
  // already ended, its envDone still to come, is left to it.
  Timer {
    id: envWatchdog
    interval: Model.ENV_TIMEOUT_MS
    repeat: false
    onTriggered: {
      if (!root.envBusy || envProc.run !== root.envRuns || !envProc.running) return
      root.envRuns++
      root.envError = Model.envStuckText(root.envFilePath, envProc.value === "auto")
      root.envBusy = false
      root.envQueued = ""
      envProc.running = false
      root.rereadEnv()
    }
  }

  Process {
    id: envProc
    property string value: ""
    property int run: 0
    property bool timedOut: false
    property bool started: false
    property int exitCode: -1
    property int exitStatus: -1
    onStarted: envProc.started = true
    // A refused write or removal says which folder and how to fix it
    // (Model.envWriteErrorText, Model.envRemoveErrorText; a crash is never
    // read as a refusal); one its timeout ended says that the file may or
    // may not have changed (Model.envTimeoutText); one whose timeout could
    // not run sh (126 or 127, never a refusal code) is left to envDone. The
    // exit of a change no longer waited for is ignored.
    onExited: function(exitCode, exitStatus) {
      if (envProc.run !== root.envRuns) return
      envProc.exitCode = exitCode
      envProc.exitStatus = exitStatus
      if (Model.gateRunNotStarted(exitCode, Number(exitStatus))) return
      if (Model.envRunTimedOut(exitCode, Number(exitStatus))) {
        envProc.timedOut = true
        root.envError = Model.envTimeoutText(root.envFilePath, envProc.value === "auto")
      } else if (exitCode !== 0)
        root.envError = envProc.value === "auto" ? Model.envRemoveErrorText(root.envFilePath, exitCode, Number(exitStatus))
          : Model.envWriteErrorText(root.envFilePath, exitCode, Number(exitStatus))
    }
    // Also reached when the command could not be started (no started or
    // exited signal). Handled a turn later, for the run that ended.
    onRunningChanged: {
      if (envProc.running) return
      var run = envProc.run
      Qt.callLater(function() { root.envDone(run) })
    }
  }
}
