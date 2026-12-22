/* ==========================================================================
   Knee-CPM Monitor — Clinical Engineering Instrumentation Logic
   Supports:
   1) Client-side multi-view navigation (#/home, #/how-it-works, #/monitoring, #/about)
   2) Persistent bilingual UI (ID default / EN) without resetting active sessions
   3) SIMULATION MODE: local kinematics generator (non-physical)
   4) MQTT MODE: SUBSCRIBE via MQTT.js WSS + POST /api/command + ACK verification
   ========================================================================== */

(function () {
  "use strict";

  const i18n = window.KNEE_CPM_I18N || {
    DEFAULT_LANG: "id",
    SUPPORTED_LANGS: ["id", "en"],
    STORAGE_KEY: "knee_cpm_lang",
    DEFAULT_AUDIENCE: "public",
    SUPPORTED_AUDIENCES: ["public", "technical"],
    AUDIENCE_STORAGE_KEY: "knee_cpm_audience",
    normalizeLang: (v) => (v === "en" ? "en" : "id"),
    normalizeAudience: (v) => (v === "technical" ? "technical" : "public"),
    t: (_lang, key) => String(key)
  };

  // Routes
  const VALID_ROUTES = ["home", "how-it-works", "monitoring", "about"];

  // Constants for scale, waveform, command & ledger
  const MIN_KNEE_ANGLE = 0;
  const MAX_SCALE_ANGLE = 90;
  const HW_MIN_ANGLE = 90;
  const HW_MAX_ANGLE = 180;
  const HW_DEFAULT_TARGET_ANGLE = 120;
  const CPM_MAX_CYCLES = 500;
  const CPM_MAX_PAUSE_SEC = 30;
  const CPM_MAX_DURATION_SEC = 3600;
  const SOFT_FLEX_MAX_STEP_DEG = 90;
  const SOFT_FLEX_MAX_PAUSE_SEC = 60;
  const HW_SPEED_MIN_PCT = 60;
  const HW_SPEED_MAX_PCT = 100;
  const HW_SPEED_DEFAULT_PCT = 100;
  const SESSION_HISTORY_STORAGE_KEY = "knee_cpm_session_history";
  const MAX_SESSION_HISTORY_ITEMS = 40;
  const VALID_MOTOR_STATES = new Set([
    "IDLE",
    "MOVING_FORWARD",
    "MOVING_REVERSE",
    "TARGET_REACHED",
    "TIMEOUT_STOP",
    "FAULT_STOP",
    "OFFLINE"
  ]);
  const MIN_TELEMETRY_ANGLE = -360;
  const MAX_TELEMETRY_ANGLE = 360;
  const SAMPLE_INTERVAL_MS = 100;
  const CHART_WINDOW_MS = 30000;
  const MAX_HISTORY_ITEMS = 50;
  const MAX_HW_RECORDS = 10000;
  const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024;
  const MAX_CSV_DATA_ROWS = 25000;
  const DEFAULT_ACK_TIMEOUT_MS = 10000;
  const COMMAND_HTTP_TIMEOUT_MS = 8000;
  const COMMAND_API_ENDPOINT = "/api/command";
  const DEFAULT_LOCAL_HTTP_URL = "http://192.168.4.1";
  const LOCAL_HTTP_POLL_MS = 500;
  const LOCAL_HTTP_TIMEOUT_MS = 3000;
  const HW_TRANSPORT_STORAGE_KEY = "knee_cpm_hw_transport";
  const LOCAL_HTTP_URL_STORAGE_KEY = "knee_cpm_local_http_url";
  const SENSOR_ERROR_KEYWORDS = ["error", "fault", "fail", "offline", "disconnect", "missing", "strong", "kuat", "not found", "invalid"];
  const DEVICE_FAULT_KEYWORDS = ["error", "fault", "batas", "limit", "emergency"];

  // Default EMQX SUBSCRIBE-only config (credentials read from js/mqtt-config.local.js)
  const DEFAULT_MQTT_CONFIG = {
    host: "y0a61260.ala.asia-southeast1.emqxsl.com",
    port: 8084,
    path: "/mqtt",
    protocol: "wss",
    username: "knee_dashboard",
    password: "",
    ackTimeoutMs: DEFAULT_ACK_TIMEOUT_MS,
    topics: {
      telemetry: "knee-cpm/telemetry",
      status: "knee-cpm/status",
      ack: "knee-cpm/ack"
    }
  };

  // Knee goniometer SVG geometry
  const KNEE_CX = 130;
  const KNEE_CY = 52;
  const TIBIA_LENGTH = 94;
  const ACTIVE_ARC_RADIUS = 60;
  const TARGET_ARC_RADIUS = 56;
  const TRIANGLE_RAY_RADIUS = 88;

  function getQueryParamFromUrl(paramName) {
    try {
      const searchVal = new URLSearchParams(window.location.search).get(paramName);
      if (searchVal !== null) return searchVal;
      const rawHash = window.location.hash || "";
      const qIdx = rawHash.indexOf("?");
      if (qIdx !== -1) {
        return new URLSearchParams(rawHash.slice(qIdx + 1)).get(paramName);
      }
    } catch (_err) {
      // Ignore malformed query strings
    }
    return null;
  }

  function detectInitialLang() {
    try {
      const queryLang = getQueryParamFromUrl("lang");
      if (queryLang && i18n.SUPPORTED_LANGS.indexOf(queryLang.trim().toLowerCase()) !== -1) {
        return i18n.normalizeLang(queryLang);
      }
      const saved = window.localStorage ? window.localStorage.getItem(i18n.STORAGE_KEY) : null;
      if (saved && i18n.SUPPORTED_LANGS.indexOf(saved.trim().toLowerCase()) !== -1) {
        return i18n.normalizeLang(saved);
      }
    } catch (_err) {
      // Ignore storage access restrictions
    }
    return i18n.DEFAULT_LANG;
  }

  function detectInitialAudience() {
    try {
      const queryAudience = getQueryParamFromUrl("audience");
      if (
        queryAudience &&
        i18n.SUPPORTED_AUDIENCES.indexOf(queryAudience.trim().toLowerCase()) !== -1
      ) {
        return i18n.normalizeAudience(queryAudience);
      }
      const saved = window.localStorage
        ? window.localStorage.getItem(i18n.AUDIENCE_STORAGE_KEY)
        : null;
      if (saved && i18n.SUPPORTED_AUDIENCES.indexOf(saved.trim().toLowerCase()) !== -1) {
        return i18n.normalizeAudience(saved);
      }
    } catch (_err) {
      // Ignore storage access restrictions
    }
    return i18n.DEFAULT_AUDIENCE;
  }

  function detectInitialHwTransport() {
    try {
      const saved = window.localStorage
        ? window.localStorage.getItem(HW_TRANSPORT_STORAGE_KEY)
        : null;
      if (saved === "local_http" || saved === "mqtt") {
        return saved;
      }
    } catch (_err) {
      // Ignore storage access restrictions
    }
    return "mqtt";
  }

  function detectInitialLocalHttpUrl() {
    try {
      const saved = window.localStorage
        ? window.localStorage.getItem(LOCAL_HTTP_URL_STORAGE_KEY)
        : null;
      if (saved && saved.trim()) {
        return saved.trim();
      }
    } catch (_err) {
      // Ignore storage access restrictions
    }
    return DEFAULT_LOCAL_HTTP_URL;
  }

  function parseRouteFromHash() {
    const rawHash = window.location.hash || "";
    const cleaned = rawHash.replace(/^#\/?/, "").split("?")[0].trim().toLowerCase();
    return VALID_ROUTES.indexOf(cleaned) !== -1 ? cleaned : "home";
  }

  // Centralized application state
  const state = {
    lang: detectInitialLang(),
    audience: detectInitialAudience(),
    activeRoute: parseRouteFromHash(),
    mode: "simulation", // "simulation" | "mqtt" (Mode Simulasi | Mode Perangkat)
    hwTransport: detectInitialHwTransport(), // "mqtt" | "local_http"

    // Movement Configuration (planned 0°–90° + positive integer Target Cycle)
    minAngle: 0,
    maxAngle: 90,
    targetCycles: 20,

    // HARDWARE TARGET, CPM & SOFT FLEXING CONFIGURATION
    hwSubMode: "cpm", // "cpm" | "manual" | "soft_flex"
    hwTargetAngle: HW_DEFAULT_TARGET_ANGLE,
    hwTargetInputVal: String(HW_DEFAULT_TARGET_ANGLE),
    hwTargetErr: null,
    hwCpmMinDeg: 0,
    hwCpmMaxDeg: 60,
    hwCpmCycles: 10,
    hwCpmFlexPauseSec: 0,
    hwCpmExtPauseSec: 0,
    hwCpmDurationMin: 0,
    hwSoftDir: "desc", // "desc" (180 -> 90) | "asc" (90 -> 180)
    hwSoftStartDeg: 180,
    hwSoftEndDeg: 90,
    hwSoftStepDeg: 10,
    hwSoftPauseSec: 3,
    hwSpeedPct: HW_SPEED_DEFAULT_PCT,

    // SIMULATION MODE state
    isRunning: false,
    hasStartedOnce: false,
    targetMaxAngle: 90,
    cycleDurationSec: 8,
    simFlexPauseSec: 0,
    simExtPauseSec: 0,
    simDurationMin: 0,
    simPhase: "idle", // "idle" | "flexion" | "dwell_flexion" | "extension" | "dwell_extension" | "paused" | "completed" | "stopped"
    simStrokeElapsedMs: 0,
    simDwellElapsedMs: 0,
    simSessionRecorded: false,
    cycleProgress: 0,
    currentAngle: 0,
    cycles: 0,
    activeElapsedMs: 0,
    simLastUpdatedAt: null,
    lastFrameTime: null,
    sampleAccumulatorMs: 0,
    samples: [],
    rafId: null,

    // HARDWARE MODE (EMQX Cloud MQTT) state
    mqttConnState: "offline", // "connecting" | "online" | "offline"
    mqttReasonKey: "monitoring.reasonNotConnected",
    mqttReasonParams: {},
    mqttReconnectAttempts: 0,
    mqttHasTelemetry: false,
    mqttAngle: null,
    mqttPrevAngle: null,
    mqttCycles: null,
    mqttTargetCycles: null,
    mqttMinAngle: null,
    mqttMaxAngle: null,
    mqttTherapyMode: "none",
    mqttTherapyStatus: "IDLE",
    mqttDirection: "NONE",
    mqttSpeedPct: HW_SPEED_DEFAULT_PCT,
    mqttCompletedSteps: null,
    mqttTotalSteps: null,
    mqttSoftStartDeg: null,
    mqttSoftEndDeg: null,
    mqttSoftStepDeg: null,
    mqttSoftPauseSec: null,
    mqttDurationSec: null,
    mqttRemainingSec: null,
    mqttSensorStatus: null,
    mqttDeviceStatus: null,
    mqttMagnetStatus: null,
    mqttMagnetTooWeak: false,
    mqttMagnetTooStrong: false,
    mqttMotorState: null,
    mqttTargetAngle: null,
    mqttMonitoring: null,
    mqttCalibrated: null,
    mqttAngleValid: null,
    mqttLastTelemetryAt: null,
    mqttSessionStartMs: 0,
    mqttSamples: [],
    lastErrorLogKey: "",
    lastErrorLogAt: 0,
    lastInvalidLogAt: 0,

    // HARDWARE MODE (Local ESP32 HTTP AP per pkeloroo.ino) state
    localHttpUrl: detectInitialLocalHttpUrl(),
    localHttpConnState: "offline", // "offline" | "connecting" | "online"
    localHttpReasonKey: "monitoring.localHttpReasonOffline",
    localHttpReasonParams: {},
    localHttpPollTimer: null,
    localHttpInFlight: false,
    localHttpToken: 0,
    localHttpMonitoring: null, // null | true | false
    localHttpSensor: null, // null | true | false
    localHttpMagnet: null, // null | true | false
    localHttpAngleValid: null, // null | true | false
    localHttpCalibrated: null, // null | true | false
    localHttpMagnetStatus: null, // null | "OK" | "NOT FOUND" | "TOO WEAK" | "TOO STRONG" | "I2C ERROR"
    localHttpMotorState: null,
    localHttpMotorActive: false,
    localHttpTargetAngle: null,
    localHttpMagnetWeak: false,
    localHttpMagnetStrong: false,
    localHttpAngle: null,
    localHttpDurationSec: null,
    localHttpTherapyMode: "none",
    localHttpTherapyStatus: "IDLE",
    localHttpDirection: "NONE",
    localHttpMinAngle: null,
    localHttpMaxAngle: null,
    localHttpCompletedCycles: null,
    localHttpTargetCycles: null,
    localHttpSpeedPct: HW_SPEED_DEFAULT_PCT,
    localHttpCompletedSteps: null,
    localHttpTotalSteps: null,
    localHttpSoftStartDeg: null,
    localHttpSoftEndDeg: null,
    localHttpSoftStepDeg: null,
    localHttpSoftPauseSec: null,
    localHttpElapsedSec: null,
    localHttpRemainingSec: null,
    localHttpLastAt: null,
    localHttpSessionStartMs: 0,
    localHttpPendingAction: null, // null | "toggle" | "calibrate" | "command"
    localHttpAlert: null, // null | { level, key, params }

    // Non-PII Session History persisted in browser localStorage
    prevHwTherapyStatus: "IDLE",
    hwActiveSessionStartMs: 0,
    sessionHistory: [],

    // Hardware telemetry archive (ONLY real hardware data for CSV export) & Imported CSV review
    hwRecordedSamples: [],
    importedHistory: null, // null | { fileName, rows, minAngle, maxAngle, durationSec }
    dataMgmtMsg: null, // null | { level, key, params }
    movementConfigErr: null, // null | { key, params, fields }

    // MQTT Command & ACK state
    mqttCmd: {
      status: "idle", // "idle" | "sending" | "waiting_ack" | "accepted" | "rejected" | "error" | "timeout" | "failed"
      pendingCommand: null,
      lastCommand: null,
      msgKey: "monitoring.cmdIdleConnectHint",
      msgParams: {},
      updatedAt: null,
      attemptSeq: 0,
      timeoutId: null
    },

    // Bilingual activity ledger store
    activityLogs: [],
    ledgerClearedInMode: null,

    hoverSampleIndex: null,
    selectedSampleIndex: null,
    selectedStageIndex: 0
  };

  let mqttClient = null;
  let mqttClientToken = 0;
  let csvImportToken = 0;
  let localHttpAbortController = null;

  // Second-order damped spring kinematics & derived angular velocity (°/s)
  const visualAnim = {
    currentAngle: 0,
    targetAngle: 0,
    velocity: 0,
    lastFrameMs: 0,
    rafId: null,
    stiffness: 195,
    damping: 25
  };

  const telemetryVel = {
    degPerSec: null,
    prevAngle: null,
    prevAtMs: 0
  };

  let simVelocityDegSec = 0;
  let activeViewTransition = null;

  // DOM Element References
  const el = {
    appMain: document.getElementById("appMain"),
    routeAnnouncer: document.getElementById("routeAnnouncer"),
    pageViews: document.querySelectorAll(".page-view"),
    routeLinks: document.querySelectorAll("[data-route-link]"),
    navMonitoringDot: document.getElementById("navMonitoringDot"),

    audienceSwitch: document.getElementById("audienceSwitch"),
    audienceIndicator: document.querySelector("#audienceSwitch .seg-indicator"),
    audiencePublicBtn: document.getElementById("audiencePublicBtn"),
    audienceTechBtn: document.getElementById("audienceTechBtn"),

    langSwitch: document.getElementById("langSwitch"),
    langIndicator: document.querySelector("#langSwitch .seg-indicator"),
    langIdBtn: document.getElementById("langIdBtn"),
    langEnBtn: document.getElementById("langEnBtn"),

    homeSnapshotPanel: document.getElementById("homeSnapshotPanel"),
    homeSnapshotPill: document.getElementById("homeSnapshotPill"),
    homeSnapshotAngle: document.getElementById("homeSnapshotAngle"),
    homeThumbArc: document.getElementById("homeThumbArc"),
    homeThumbTibiaRig: document.getElementById("homeThumbTibiaRig"),
    homeSnapshotSource: document.getElementById("homeSnapshotSource"),
    homeSnapshotConn: document.getElementById("homeSnapshotConn"),
    homeSnapshotActuator: document.getElementById("homeSnapshotActuator"),
    homeSnapshotNote: document.getElementById("homeSnapshotNote"),

    monitoringKinematicsZone: document.getElementById("monitoringKinematicsZone"),
    monitoringSourcePill: document.getElementById("monitoringSourcePill"),
    modeSwitch: document.querySelector(".mode-switch"),
    modeIndicator: document.querySelector(".mode-switch .seg-indicator"),
    modeSimBtn: document.getElementById("modeSimBtn"),
    modeMqttBtn: document.getElementById("modeMqttBtn"),
    modeMqttDot: document.getElementById("modeMqttDot"),

    angleValue: document.getElementById("angleValue"),
    angleDescription: document.getElementById("angleDescription"),
    primaryDataSourceVal: document.getElementById("primaryDataSourceVal"),
    primaryLastUpdatedVal: document.getElementById("primaryLastUpdatedVal"),
    primaryCalibrationVal: document.getElementById("primaryCalibrationVal"),
    motionPhaseBadge: document.getElementById("motionPhaseBadge"),
    targetRangeLabel: document.getElementById("targetRangeLabel"),
    goniometerVelocityVal: document.getElementById("goniometerVelocityVal"),

    kneeSvg: document.getElementById("kneeSvg"),
    tibiaRig: document.getElementById("tibiaRig"),
    hingeRotor: document.getElementById("hingeRotor"),
    targetArcPath: document.getElementById("targetArcPath"),
    activeTrianglePath: document.getElementById("activeTrianglePath"),
    activeArcPath: document.getElementById("activeArcPath"),
    activeRefRay: document.getElementById("activeRefRay"),
    rightAngleHint: document.getElementById("rightAngleHint"),
    svgAngleValue: document.getElementById("svgAngleValue"),
    svgPoseLabel: document.getElementById("svgPoseLabel"),
    tibiaGlow: document.getElementById("tibiaGlow"),
    tibiaArm: document.getElementById("tibiaArm"),
    ankleJoint: document.getElementById("ankleJoint"),
    svgTick0: document.getElementById("svgTick0"),
    svgTick1: document.getElementById("svgTick1"),
    svgTick2: document.getElementById("svgTick2"),
    svgTick3: document.getElementById("svgTick3"),

    romRuler: document.getElementById("romRuler"),
    romTick0: document.getElementById("romTick0"),
    romTick1: document.getElementById("romTick1"),
    romTick2: document.getElementById("romTick2"),
    romTick3: document.getElementById("romTick3"),

    romTargetZone: document.getElementById("romTargetZone"),
    romFillBar: document.getElementById("romFillBar"),
    romThumb: document.getElementById("romThumb"),

    simControlsRow: document.getElementById("simControlsRow"),
    simSpeedGroup: document.getElementById("simSpeedGroup"),
    hwTargetGroup: document.getElementById("hwTargetGroup"),
    hwModeSwitch: document.getElementById("hwModeSwitch"),
    hwModeCpmBtn: document.getElementById("hwModeCpmBtn"),
    hwModeManualBtn: document.getElementById("hwModeManualBtn"),
    hwModeSoftFlexBtn: document.getElementById("hwModeSoftFlexBtn"),
    hwCpmFieldsPanel: document.getElementById("hwCpmFieldsPanel"),
    hwManualFieldsPanel: document.getElementById("hwManualFieldsPanel"),
    hwSoftFlexFieldsPanel: document.getElementById("hwSoftFlexFieldsPanel"),
    softFlexDirSwitch: document.getElementById("softFlexDirSwitch"),
    softFlexDirDescBtn: document.getElementById("softFlexDirDescBtn"),
    softFlexDirAscBtn: document.getElementById("softFlexDirAscBtn"),
    hwSoftStartInput: document.getElementById("hwSoftStartInput"),
    hwSoftEndInput: document.getElementById("hwSoftEndInput"),
    hwSoftStartClin: document.getElementById("hwSoftStartClin"),
    hwSoftEndClin: document.getElementById("hwSoftEndClin"),
    hwSoftStepInput: document.getElementById("hwSoftStepInput"),
    hwSoftPauseInput: document.getElementById("hwSoftPauseInput"),
    hwSoftSequencePreview: document.getElementById("hwSoftSequencePreview"),
    hwCpmMinInput: document.getElementById("hwCpmMinInput"),
    hwCpmMaxInput: document.getElementById("hwCpmMaxInput"),
    hwCpmMinEquiv: document.getElementById("hwCpmMinEquiv"),
    hwCpmMaxEquiv: document.getElementById("hwCpmMaxEquiv"),
    hwCpmCyclesInput: document.getElementById("hwCpmCyclesInput"),
    hwCpmDurationMinInput: document.getElementById("hwCpmDurationMinInput"),
    hwCpmFlexPauseInput: document.getElementById("hwCpmFlexPauseInput"),
    hwCpmExtPauseInput: document.getElementById("hwCpmExtPauseInput"),
    hwTargetInput: document.getElementById("hwTargetInput"),
    hwTargetSlider: document.getElementById("hwTargetSlider"),
    hwTargetReadout: document.getElementById("hwTargetReadout"),
    hwTargetClinicalBadge: document.getElementById("hwTargetClinicalBadge"),
    hwSpeedSlider: document.getElementById("hwSpeedSlider"),
    hwSpeedReadout: document.getElementById("hwSpeedReadout"),
    hwTargetError: document.getElementById("hwTargetError"),
    therapyStatusBadge: document.getElementById("therapyStatusBadge"),
    hwRawAngleMetaCell: document.getElementById("hwRawAngleMetaCell"),
    primaryHwAngleVal: document.getElementById("primaryHwAngleVal"),
    movementConfigDisclosure: document.getElementById("movementConfigDisclosure"),
    targetAngleSliderLabel: document.getElementById("targetAngleSliderLabel"),
    targetAngleSlider: document.getElementById("targetAngleSlider"),
    targetAngleReadout: document.getElementById("targetAngleReadout"),
    speedSelector: document.getElementById("speedSelector"),
    speedIndicator: document.querySelector("#speedSelector .seg-indicator"),
    speedButtons: document.querySelectorAll("#speedSelector .speed-btn"),
    actuatorControlsBar: document.getElementById("actuatorControlsBar"),
    publicMqttReadOnlyNote: document.getElementById("publicMqttReadOnlyNote"),
    startBtn: document.getElementById("startBtn"),
    pauseResumeBtn: document.getElementById("pauseResumeBtn"),
    pauseResumeLabel: document.getElementById("pauseResumeLabel"),
    stopBtn: document.getElementById("stopBtn"),
    resetPositionBtn: document.getElementById("resetPositionBtn"),
    resetBtn: document.getElementById("resetBtn"),
    resetBtnLabel: document.getElementById("resetBtnLabel"),
    mqttCommandPanel: document.getElementById("mqttCommandPanel"),
    mqttCmdBadge: document.getElementById("mqttCmdBadge"),
    mqttCmdMessage: document.getElementById("mqttCmdMessage"),
    operatorAccessNote: document.getElementById("operatorAccessNote"),

    cycleCount: document.getElementById("cycleCount"),
    cycleProgressFill: document.getElementById("cycleProgressFill"),
    cycleProgressText: document.getElementById("cycleProgressText"),
    durationDisplay: document.getElementById("durationDisplay"),
    remainingDurationText: document.getElementById("remainingDurationText"),
    durationStatusText: document.getElementById("durationStatusText"),
    activePhaseDisplay: document.getElementById("activePhaseDisplay"),
    activeRomSummary: document.getElementById("activeRomSummary"),
    activeSpeedSummary: document.getElementById("activeSpeedSummary"),
    sessionHistoryZone: document.getElementById("sessionHistoryZone"),
    sessionHistoryEmpty: document.getElementById("sessionHistoryEmpty"),
    sessionHistoryTableWrap: document.getElementById("sessionHistoryTableWrap"),
    sessionHistoryBody: document.getElementById("sessionHistoryBody"),
    clearSessionHistoryBtn: document.getElementById("clearSessionHistoryBtn"),

    headerConnBadge: document.getElementById("headerConnBadge"),
    headerConnDot: document.getElementById("headerConnDot"),
    headerConnText: document.getElementById("headerConnText"),
    headerMonitoringBadge: document.getElementById("headerMonitoringBadge"),
    headerMonitoringDot: document.getElementById("headerMonitoringDot"),
    headerMonitoringText: document.getElementById("headerMonitoringText"),
    headerSensorBadge: document.getElementById("headerSensorBadge"),
    headerSensorDot: document.getElementById("headerSensorDot"),
    headerSensorText: document.getElementById("headerSensorText"),

    importedDataBanner: document.getElementById("importedDataBanner"),
    importedBannerSub: document.getElementById("importedBannerSub"),
    exitImportViewBtn: document.getElementById("exitImportViewBtn"),

    hwMonitoringControlBar: document.getElementById("hwMonitoringControlBar"),
    hwTransportSwitch: document.getElementById("hwTransportSwitch"),
    hwTransportIndicator: document.querySelector("#hwTransportSwitch .seg-indicator"),
    hwTransportMqttBtn: document.getElementById("hwTransportMqttBtn"),
    hwTransportHttpBtn: document.getElementById("hwTransportHttpBtn"),
    localHttpConfigRow: document.getElementById("localHttpConfigRow"),
    localHttpUrlInput: document.getElementById("localHttpUrlInput"),
    localHttpConnectBtn: document.getElementById("localHttpConnectBtn"),
    localHttpMixedContentWarn: document.getElementById("localHttpMixedContentWarn"),
    localHttpCorsNote: document.getElementById("localHttpCorsNote"),
    localHttpMonitoringRow: document.getElementById("localHttpMonitoringRow"),
    monitoringToggleBtn: document.getElementById("monitoringToggleBtn"),
    monitoringToggleStateText: document.getElementById("monitoringToggleStateText"),
    calibrateZeroBtn: document.getElementById("calibrateZeroBtn"),
    monitoringControlAlert: document.getElementById("monitoringControlAlert"),

    movementConfigSyncBadge: document.getElementById("movementConfigSyncBadge"),
    minAngleInput: document.getElementById("minAngleInput"),
    maxAngleInput: document.getElementById("maxAngleInput"),
    targetCycleInput: document.getElementById("targetCycleInput"),
    simFlexPauseInput: document.getElementById("simFlexPauseInput"),
    simExtPauseInput: document.getElementById("simExtPauseInput"),
    simDurationMinInput: document.getElementById("simDurationMinInput"),
    applyMovementConfigBtn: document.getElementById("applyMovementConfigBtn"),
    movementConfigSummary: document.getElementById("movementConfigSummary"),
    movementConfigError: document.getElementById("movementConfigError"),
    movementConfigHwNote: document.getElementById("movementConfigHwNote"),

    as5600StatusBadge: document.getElementById("as5600StatusBadge"),
    as5600ReadingInfo: document.getElementById("as5600ReadingInfo"),
    magnetStatusRow: document.getElementById("magnetStatusRow"),
    magnetStatusBadge: document.getElementById("magnetStatusBadge"),

    mqttReconnectBtn: document.getElementById("mqttReconnectBtn"),
    connCardPill: document.getElementById("connCardPill"),
    modeOperationDetail: document.getElementById("modeOperationDetail"),
    registerDataSourceDetail: document.getElementById("registerDataSourceDetail"),
    deviceStatusDetail: document.getElementById("deviceStatusDetail"),
    monitoringStatusDetail: document.getElementById("monitoringStatusDetail"),
    publicDeviceConnDetail: document.getElementById("publicDeviceConnDetail"),
    brokerDeviceLabel: document.getElementById("brokerDeviceLabel"),
    espStatusDetail: document.getElementById("espStatusDetail"),
    wifiStatusDetail: document.getElementById("wifiStatusDetail"),
    mqttConnRegisterDetail: document.getElementById("mqttConnRegisterDetail"),
    actuatorStatusBadge: document.getElementById("actuatorStatusBadge"),
    actuatorStatusNote: document.getElementById("actuatorStatusNote"),
    mqttTopicsRow: document.getElementById("mqttTopicsRow"),
    mqttTopicsDetail: document.getElementById("mqttTopicsDetail"),
    mqttCmdTopicRow: document.getElementById("mqttCmdTopicRow"),
    mqttCmdTopicDetail: document.getElementById("mqttCmdTopicDetail"),
    mqttCmdStatusRow: document.getElementById("mqttCmdStatusRow"),
    mqttCmdRegisterDetail: document.getElementById("mqttCmdRegisterDetail"),
    lastTelemetryRow: document.getElementById("lastTelemetryRow"),
    lastTelemetryDetail: document.getElementById("lastTelemetryDetail"),
    sessionStateDetail: document.getElementById("sessionStateDetail"),
    rateOrProtocolLabel: document.getElementById("rateOrProtocolLabel"),
    rateOrProtocolDetail: document.getElementById("rateOrProtocolDetail"),

    chartContainer: document.getElementById("chartContainer"),
    chartSubtitle: document.getElementById("chartSubtitle"),
    chartHistoryPill: document.getElementById("chartHistoryPill"),
    angleChart: document.getElementById("angleChart"),
    chartEmptyHint: document.getElementById("chartEmptyHint"),
    chartTooltip: document.getElementById("chartTooltip"),
    chartInspectReadout: document.getElementById("chartInspectReadout"),
    chartInspectText: document.getElementById("chartInspectText"),
    chartUnpinBtn: document.getElementById("chartUnpinBtn"),

    scrollProgressBar: document.getElementById("scrollProgressBar"),
    ambientSpotlight: document.getElementById("ambientSpotlight"),
    instrumentHeader: document.querySelector(".instrument-header"),
    mobileNavToggleBtn: document.getElementById("mobileNavToggleBtn"),
    headerNavDrawer: document.getElementById("headerNavDrawer"),
    primaryNav: document.querySelector(".primary-nav"),
    navActiveIndicator: document.getElementById("navActiveIndicator"),
    toastRegion: document.getElementById("toastRegion"),
    backToTopBtn: document.getElementById("backToTopBtn"),
    flowPulseToggleBtn: document.getElementById("flowPulseToggleBtn"),
    flowPulseToggleText: document.getElementById("flowPulseToggleText"),

    howStageButtons: document.querySelectorAll(".arch-flow-4 .arch-node"),
    howStageTitle: document.getElementById("howStageTitle"),
    howStageDesc: document.getElementById("howStageDesc"),
    howStageSpec: document.getElementById("howStageSpec"),
    howStageLiveStatus: document.getElementById("howStageLiveStatus"),

    dataManagementZone: document.getElementById("dataManagementZone"),
    hwRecordCountBadge: document.getElementById("hwRecordCountBadge"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    importCsvBtn: document.getElementById("importCsvBtn"),
    importCsvFileInput: document.getElementById("importCsvFileInput"),
    dataMgmtStatusMsg: document.getElementById("dataMgmtStatusMsg"),
    importedSummaryCard: document.getElementById("importedSummaryCard"),
    importedFileNameVal: document.getElementById("importedFileNameVal"),
    importedRowCountVal: document.getElementById("importedRowCountVal"),
    importedAngleRangeVal: document.getElementById("importedAngleRangeVal"),
    importedSpanVal: document.getElementById("importedSpanVal"),
    exitImportCardBtn: document.getElementById("exitImportCardBtn"),

    activityList: document.getElementById("activityList"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn")
  };

  let chartCtx = null;
  let chartWidth = 0;
  let chartHeight = 0;
  let plottedPoints = [];
  let lastChartEmptyHintHtml = "";
  let lastSyncedMode = null;
  let lastSyncedSpeed = null;
  let lastSyncedLang = null;
  let lastSyncedAudience = null;
  let lastSyncedTransport = null;
  let lastSliderFillAngle = null;

  const feedbackTimers = new WeakMap();
  const chartAnim = {
    rafId: null,
    tipStartMs: 0,
    tipDurationMs: 200,
    prevPoint: null,
    nextPoint: null,
    revealStartMs: 0,
    revealDurationMs: 320
  };

  function flashControlFeedback(node, feedbackState, durationMs) {
    if (!node) return;
    const prevTimer = feedbackTimers.get(node);
    if (prevTimer) window.clearTimeout(prevTimer);
    node.setAttribute("data-feedback", feedbackState);
    const tid = window.setTimeout(() => {
      node.removeAttribute("data-feedback");
      feedbackTimers.delete(node);
    }, durationMs || 1200);
    feedbackTimers.set(node, tid);
  }

  function flashUpdated(node) {
    if (!node || prefersReducedMotion()) return;
    node.classList.remove("is-updated");
    void node.offsetWidth;
    node.classList.add("is-updated");
  }

  /* ------------------------------------------------------------------------
     Translation & Routing Helpers
     ------------------------------------------------------------------------ */
  function resolveTemplateParams(params) {
    if (!params || typeof params !== "object") return params;
    const keyMap = [
      ["reasonKey", "reason"],
      ["detailKey", "detail"],
      ["noteKey", "note"],
      ["connKey", "conn"],
      ["transportKey", "transport"],
      ["channelKey", "channel"],
      ["errKey", "err"]
    ];
    let resolved = null;
    for (let i = 0; i < keyMap.length; i += 1) {
      const [keyProp, outProp] = keyMap[i];
      if (typeof params[keyProp] === "string" && !params[outProp]) {
        if (!resolved) resolved = { ...params };
        resolved[outProp] = i18n.t(state.lang, params[keyProp]);
      }
    }
    return resolved || params;
  }

  function tr(key, params) {
    return i18n.t(state.lang, key, resolveTemplateParams(params));
  }

  function updateDocumentTitle() {
    const titleKeyMap = {
      home: "meta.titleHome",
      "how-it-works": "meta.titleHowItWorks",
      monitoring: "meta.titleMonitoring",
      about: "meta.titleAbout"
    };
    document.title = tr(titleKeyMap[state.activeRoute] || "meta.titleHome");
  }

  function applyStaticTranslations() {
    document.documentElement.lang = state.lang;
    document.body.setAttribute("data-audience", state.audience);
    updateDocumentTitle();

    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const key = node.getAttribute("data-i18n");
      if (key) {
        node.textContent = tr(key);
      }
    });

    const isTech = state.audience === "technical";
    document.querySelectorAll("[data-i18n-public][data-i18n-technical]").forEach((node) => {
      const key = node.getAttribute(isTech ? "data-i18n-technical" : "data-i18n-public");
      if (key) {
        node.textContent = tr(key);
      }
    });

    document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
      const key = node.getAttribute("data-i18n-aria");
      if (key) {
        node.setAttribute("aria-label", tr(key));
      }
    });

    document.querySelectorAll("[data-i18n-title]").forEach((node) => {
      const key = node.getAttribute("data-i18n-title");
      if (key) {
        node.setAttribute("title", tr(key));
      }
    });

    syncFlowPulseToggleLabel();
  }

  function syncFlowPulseToggleLabel() {
    if (!el.flowPulseToggleText) return;
    const bus = document.getElementById("signalBusDiagram");
    const paused = Boolean(bus && bus.classList.contains("is-paused"));
    el.flowPulseToggleText.textContent = paused
      ? tr("how.flowPlayLabel")
      : tr("how.flowPauseLabel");
  }

  function setMobileNavOpen(nextOpen) {
    if (!el.instrumentHeader || !el.mobileNavToggleBtn) return;
    const wasOpen = el.instrumentHeader.classList.contains("is-menu-open");
    const open = Boolean(nextOpen);
    el.instrumentHeader.classList.toggle("is-menu-open", open);
    el.mobileNavToggleBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      window.requestAnimationFrame(() => {
        syncAllSegmentedIndicators(true);
        if (
          !wasOpen &&
          el.headerNavDrawer &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(max-width: 900px)").matches
        ) {
          const firstTarget =
            el.headerNavDrawer.querySelector(".nav-link.is-active, .nav-link") ||
            el.headerNavDrawer.querySelector("a[href], button:not([disabled])");
          if (firstTarget && typeof firstTarget.focus === "function") {
            firstTarget.focus({ preventScroll: true });
          }
        }
      });
    }
  }

  function setAudience(nextAudience) {
    const normalized = i18n.normalizeAudience(nextAudience);
    if (state.audience === normalized) return;

    state.audience = normalized;
    try {
      if (window.localStorage) {
        window.localStorage.setItem(i18n.AUDIENCE_STORAGE_KEY, normalized);
      }
    } catch (_err) {
      // Ignore storage write errors
    }

    if (el.audiencePublicBtn && el.audienceTechBtn) {
      el.audiencePublicBtn.classList.toggle("is-active", normalized === "public");
      el.audiencePublicBtn.setAttribute("aria-pressed", String(normalized === "public"));
      el.audienceTechBtn.classList.toggle("is-active", normalized === "technical");
      el.audienceTechBtn.setAttribute("aria-pressed", String(normalized === "technical"));
    }

    applyStaticTranslations();
    renderUI();
    drawChart();
    syncAllSegmentedIndicators(true);
    syncHowStageDetail();
    refreshScrollReveals();
    syncScrollChrome();

    if (state.activeRoute === "monitoring") {
      window.requestAnimationFrame(() => {
        resizeChartCanvas();
        syncAllSegmentedIndicators(true);
        drawChart();
      });
    }
  }

  function setLanguage(nextLang) {
    const normalized = i18n.normalizeLang(nextLang);
    if (state.lang === normalized) return;

    state.lang = normalized;
    try {
      if (window.localStorage) {
        window.localStorage.setItem(i18n.STORAGE_KEY, normalized);
      }
    } catch (_err) {
      // Ignore storage write errors
    }

    if (el.langIdBtn && el.langEnBtn) {
      el.langIdBtn.classList.toggle("is-active", normalized === "id");
      el.langIdBtn.setAttribute("aria-pressed", String(normalized === "id"));
      el.langEnBtn.classList.toggle("is-active", normalized === "en");
      el.langEnBtn.setAttribute("aria-pressed", String(normalized === "en"));
    }

    applyStaticTranslations();
    disarmAllConfirmations();
    renderActivityLog();
    renderSessionHistory();
    renderUI();
    drawChart();
    syncAllSegmentedIndicators(true);
    syncHowStageDetail();
  }

  function assignMorphTransitionNames(routeName) {
    const isHome = routeName === "home";
    const isMon = routeName === "monitoring";
    if (el.homeSnapshotPanel) {
      el.homeSnapshotPanel.style.viewTransitionName = isHome ? "instrument-bay" : "";
    }
    if (el.homeSnapshotPill) {
      el.homeSnapshotPill.style.viewTransitionName = isHome ? "instrument-pill" : "";
    }
    if (el.homeSnapshotAngle) {
      el.homeSnapshotAngle.style.viewTransitionName = isHome ? "instrument-angle" : "";
    }
    if (el.monitoringKinematicsZone) {
      el.monitoringKinematicsZone.style.viewTransitionName = isMon ? "instrument-bay" : "";
    }
    if (el.monitoringSourcePill) {
      el.monitoringSourcePill.style.viewTransitionName = isMon ? "instrument-pill" : "";
    }
    if (el.angleValue) {
      el.angleValue.style.viewTransitionName = isMon ? "instrument-angle" : "";
    }
  }

  function clearMorphTransitionNames() {
    [
      el.homeSnapshotPanel,
      el.homeSnapshotPill,
      el.homeSnapshotAngle,
      el.monitoringKinematicsZone,
      el.monitoringSourcePill,
      el.angleValue
    ].forEach((node) => {
      if (node) node.style.viewTransitionName = "";
    });
  }

  function applyRouteDomState(resolvedRoute, routeChanged, opts, useViewTransition) {
    state.activeRoute = resolvedRoute;
    document.body.setAttribute("data-route", resolvedRoute);

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", resolvedRoute === "monitoring" ? "#0f171b" : "#f7f9fa");
    }

    if (opts.updateHash) {
      const targetHash = `#/${resolvedRoute}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }

    setMobileNavOpen(false);
    disarmAllConfirmations();

    el.pageViews.forEach((section) => {
      const match = section.getAttribute("data-route") === resolvedRoute;
      if (match && routeChanged && !prefersReducedMotion() && !useViewTransition) {
        section.style.animation = "none";
        section.hidden = false;
        void section.offsetWidth;
        section.style.animation = "";
      } else {
        section.hidden = !match;
      }
    });

    el.routeLinks.forEach((link) => {
      const target = link.getAttribute("data-route-link");
      const isNavLink = link.classList.contains("nav-link");
      const isActive = target === resolvedRoute;
      if (isNavLink) {
        link.classList.toggle("is-active", isActive);
        if (isActive) {
          link.setAttribute("aria-current", "page");
        } else {
          link.removeAttribute("aria-current");
        }
      }
    });

    updateDocumentTitle();

    const announcer = el.routeAnnouncer || document.getElementById("routeAnnouncer");
    if (routeChanged && opts.announce !== false && announcer) {
      announcer.textContent = document.title;
    }

    if (resolvedRoute === "monitoring") {
      window.requestAnimationFrame(() => {
        resizeChartCanvas();
        syncAllSegmentedIndicators(true);
        drawChart();
      });
    } else {
      syncAllSegmentedIndicators(true);
    }

    syncHowStageDetail();
    refreshScrollReveals();
    window.requestAnimationFrame(syncScrollChrome);

    if (routeChanged && opts.focusMain !== false && el.appMain) {
      el.appMain.focus({ preventScroll: true });
    }

    if (routeChanged && opts.scroll !== false) {
      window.scrollTo({ top: 0, behavior: useViewTransition || prefersReducedMotion() ? "auto" : "smooth" });
    }
  }

  function setRoute(nextRoute, options) {
    const opts = options || {};
    const resolvedRoute = VALID_ROUTES.indexOf(nextRoute) !== -1 ? nextRoute : "home";
    const prevRoute = state.activeRoute;
    const routeChanged = prevRoute !== resolvedRoute;
    const canViewTransition =
      routeChanged &&
      opts.useTransition !== false &&
      typeof document.startViewTransition === "function" &&
      !prefersReducedMotion();

    if (!canViewTransition) {
      clearMorphTransitionNames();
      applyRouteDomState(resolvedRoute, routeChanged, opts, false);
      return;
    }

    if (activeViewTransition && typeof activeViewTransition.skipTransition === "function") {
      try {
        activeViewTransition.skipTransition();
      } catch (_err) {
        // Ignore skipped transition error
      }
      activeViewTransition = null;
    }

    const isInstrumentMorph =
      (prevRoute === "home" && resolvedRoute === "monitoring") ||
      (prevRoute === "monitoring" && resolvedRoute === "home");

    document.documentElement.classList.add("vt-active");
    if (isInstrumentMorph) {
      assignMorphTransitionNames(prevRoute);
    } else {
      clearMorphTransitionNames();
    }

    try {
      const transition = document.startViewTransition(() => {
        if (isInstrumentMorph) {
          assignMorphTransitionNames(resolvedRoute);
        }
        applyRouteDomState(resolvedRoute, routeChanged, opts, true);
      });
      activeViewTransition = transition;
      if (transition && transition.finished && typeof transition.finished.finally === "function") {
        transition.finished.finally(() => {
          if (activeViewTransition === transition) {
            activeViewTransition = null;
          }
          clearMorphTransitionNames();
          document.documentElement.classList.remove("vt-active");
        });
      }
    } catch (_err) {
      clearMorphTransitionNames();
      document.documentElement.classList.remove("vt-active");
      applyRouteDomState(resolvedRoute, routeChanged, opts, false);
    }
  }

  function setChartEmptyHintHtml(html) {
    if (!el.chartEmptyHint || html === lastChartEmptyHintHtml) return;
    lastChartEmptyHintHtml = html;
    el.chartEmptyHint.innerHTML = html;
  }

  function showChartTooltip() {
    if (!el.chartTooltip) return;
    el.chartTooltip.classList.add("is-visible");
    el.chartTooltip.setAttribute("aria-hidden", "false");
  }

  function hideChartTooltipElement() {
    if (!el.chartTooltip) return;
    el.chartTooltip.classList.remove("is-visible");
    el.chartTooltip.setAttribute("aria-hidden", "true");
    el.chartTooltip.style.left = "0px";
    el.chartTooltip.style.top = "0px";
  }

  function syncSegmentedIndicator(container, indicatorEl, activeEl, instant) {
    if (!container || !indicatorEl || !activeEl) return;
    const width = activeEl.offsetWidth;
    const left = activeEl.offsetLeft;
    if (width <= 0) return;

    const skipTransition = instant || prefersReducedMotion();
    if (skipTransition) {
      indicatorEl.classList.add("no-transition");
    }

    container.classList.add("has-indicator");
    indicatorEl.style.width = `${width}px`;
    indicatorEl.style.transform = `translateX(${left}px)`;

    if (skipTransition) {
      void indicatorEl.offsetWidth;
      window.requestAnimationFrame(() => {
        indicatorEl.classList.remove("no-transition");
      });
    }
  }

  function syncAllSegmentedIndicators(instant) {
    const activeAudienceBtn = state.audience === "technical" ? el.audienceTechBtn : el.audiencePublicBtn;
    syncSegmentedIndicator(el.audienceSwitch, el.audienceIndicator, activeAudienceBtn, instant);
    lastSyncedAudience = state.audience;

    const activeLangBtn = state.lang === "en" ? el.langEnBtn : el.langIdBtn;
    syncSegmentedIndicator(el.langSwitch, el.langIndicator, activeLangBtn, instant);
    lastSyncedLang = state.lang;

    const activeModeBtn = state.mode === "simulation" ? el.modeSimBtn : el.modeMqttBtn;
    syncSegmentedIndicator(el.modeSwitch, el.modeIndicator, activeModeBtn, instant);
    lastSyncedMode = state.mode;

    const selectedSpeedBtn = Array.from(el.speedButtons || []).find((btn) =>
      btn.classList.contains("is-selected")
    );
    syncSegmentedIndicator(el.speedSelector, el.speedIndicator, selectedSpeedBtn, instant);
    lastSyncedSpeed = state.cycleDurationSec;

    const activeTransportBtn =
      state.hwTransport === "local_http" ? el.hwTransportHttpBtn : el.hwTransportMqttBtn;
    syncSegmentedIndicator(el.hwTransportSwitch, el.hwTransportIndicator, activeTransportBtn, instant);
    lastSyncedTransport = state.hwTransport;

    if (el.hwModeSwitch) {
      const hwModeInd = el.hwModeSwitch.querySelector(".seg-indicator");
      const activeSubBtn =
        state.hwSubMode === "manual"
          ? el.hwModeManualBtn
          : state.hwSubMode === "soft_flex"
            ? el.hwModeSoftFlexBtn
            : el.hwModeCpmBtn;
      syncSegmentedIndicator(el.hwModeSwitch, hwModeInd, activeSubBtn, instant);
    }
    if (el.softFlexDirSwitch) {
      const softDirInd = el.softFlexDirSwitch.querySelector(".seg-indicator");
      const activeDirBtn = state.hwSoftDir === "asc" ? el.softFlexDirAscBtn : el.softFlexDirDescBtn;
      syncSegmentedIndicator(el.softFlexDirSwitch, softDirInd, activeDirBtn, instant);
    }

    syncNavIndicator(instant);
  }

  /* ------------------------------------------------------------------------
     Visual Polish Helpers: Nav Slider, Scroll Chrome, Spotlight, Reveals, Stages, Toasts
     ------------------------------------------------------------------------ */
  function syncNavIndicator(instant) {
    if (!el.primaryNav || !el.navActiveIndicator) return;
    const activeLink = el.primaryNav.querySelector(".nav-link.is-active");
    if (!activeLink) {
      el.navActiveIndicator.classList.remove("is-visible");
      return;
    }

    const w = activeLink.offsetWidth;
    const h = activeLink.offsetHeight;
    if (w <= 0 || h <= 0) return;

    const x = activeLink.offsetLeft + 10;
    const targetW = Math.max(16, w - 20);
    const y = activeLink.offsetTop + h - 4;

    const skip = instant || prefersReducedMotion();
    if (skip) {
      el.navActiveIndicator.style.transition = "none";
    }

    el.primaryNav.classList.add("has-indicator");
    el.navActiveIndicator.style.width = `${targetW}px`;
    el.navActiveIndicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    el.navActiveIndicator.classList.add("is-visible");

    if (skip) {
      void el.navActiveIndicator.offsetWidth;
      window.requestAnimationFrame(() => {
        if (el.navActiveIndicator) {
          el.navActiveIndicator.style.transition = "";
        }
      });
    }
  }

  let scrollChromeRaf = null;
  function syncScrollChrome() {
    scrollChromeRaf = null;
    const doc = document.documentElement;
    const scrollTop = window.scrollY || doc.scrollTop || 0;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const ratio = maxScroll > 40 ? clamp(scrollTop / maxScroll, 0, 1) : 0;

    if (el.scrollProgressBar) {
      el.scrollProgressBar.style.setProperty("--scroll-progress", ratio.toFixed(4));
      el.scrollProgressBar.classList.toggle("is-visible", maxScroll > 40);
    }

    if (el.instrumentHeader) {
      el.instrumentHeader.classList.toggle("is-scrolled", scrollTop > 12);
    }

    if (el.backToTopBtn) {
      el.backToTopBtn.hidden = scrollTop <= 360;
    }
  }

  function scheduleScrollChromeSync() {
    if (scrollChromeRaf !== null) return;
    scrollChromeRaf = window.requestAnimationFrame(syncScrollChrome);
  }

  function initScrollChrome() {
    window.addEventListener("scroll", scheduleScrollChromeSync, { passive: true });
    window.addEventListener("resize", scheduleScrollChromeSync, { passive: true });
    if (el.backToTopBtn) {
      el.backToTopBtn.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      });
    }
    syncScrollChrome();
  }

  function cleanStatusCardValue(raw) {
    return String(raw || "")
      .replace(/^(KONEKSI|STATUS|MONITORING|SENSOR|AS5600)\s*:\s*/i, "")
      .trim();
  }

  function initAmbientSpotlight() {
    const spot = el.ambientSpotlight;
    if (!spot || typeof window.matchMedia !== "function") return;
    const pointerQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
    if (!pointerQuery.matches || prefersReducedMotion()) return;

    let targetX = Math.round(window.innerWidth * 0.5);
    let targetY = Math.round(window.innerHeight * 0.25);
    let currentX = targetX;
    let currentY = targetY;
    let pointerMoves = 0;
    let rafId = null;

    function tickSpotlight() {
      rafId = null;
      currentX += (targetX - currentX) * 0.14;
      currentY += (targetY - currentY) * 0.14;
      spot.style.setProperty("--spot-x", `${currentX.toFixed(1)}px`);
      spot.style.setProperty("--spot-y", `${currentY.toFixed(1)}px`);
      if (Math.abs(targetX - currentX) > 0.5 || Math.abs(targetY - currentY) > 0.5) {
        rafId = window.requestAnimationFrame(tickSpotlight);
      }
    }

    document.addEventListener(
      "pointermove",
      (e) => {
        if (!pointerQuery.matches || (e.pointerType && e.pointerType !== "mouse")) {
          spot.classList.remove("is-active");
          return;
        }
        if (prefersReducedMotion()) {
          spot.classList.remove("is-active");
          return;
        }
        targetX = e.clientX;
        targetY = e.clientY;
        pointerMoves += 1;
        if (pointerMoves === 1) {
          currentX = targetX;
          currentY = targetY;
          spot.style.setProperty("--spot-x", `${currentX.toFixed(1)}px`);
          spot.style.setProperty("--spot-y", `${currentY.toFixed(1)}px`);
          return;
        }
        spot.classList.add("is-active");
        if (rafId === null) {
          rafId = window.requestAnimationFrame(tickSpotlight);
        }
      },
      { passive: true }
    );

    if (typeof pointerQuery.addEventListener === "function") {
      pointerQuery.addEventListener("change", (ev) => {
        if (!ev.matches) {
          spot.classList.remove("is-active");
        }
      });
    }

    document.addEventListener(
      "touchstart",
      () => {
        spot.classList.remove("is-active");
      },
      { passive: true }
    );

    document.addEventListener("pointerleave", () => {
      spot.classList.remove("is-active");
    });
  }

  let revealObserver = null;
  function refreshScrollReveals() {
    const targets = document.querySelectorAll("[data-reveal]:not(.is-revealed)");
    if (!targets.length) return;

    if (prefersReducedMotion() || !("IntersectionObserver" in window)) {
      targets.forEach((node) => node.classList.add("is-revealed"));
      return;
    }

    document.documentElement.classList.add("reveal-ready");

    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight * 0.92) {
              entry.target.classList.add("is-revealed");
              revealObserver.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.1, rootMargin: "0px 0px -48px 0px" }
      );
    }

    const immediateVisible = [];
    targets.forEach((node) => {
      if (node.closest("[hidden]")) return;
      const rect = node.getBoundingClientRect();
      if (rect.height > 0 && rect.top <= window.innerHeight * 0.92 && rect.bottom >= 0) {
        immediateVisible.push(node);
      } else {
        revealObserver.observe(node);
      }
    });

    if (immediateVisible.length > 0) {
      window.requestAnimationFrame(() => {
        immediateVisible.forEach((node) => {
          node.classList.add("is-revealed");
          if (revealObserver) revealObserver.unobserve(node);
        });
      });
    }
  }

  let lastSyncedStageIndex = -1;
  let stageCopySwapTimer = null;
  let stageCopyAnims = [];
  function syncHowStageDetail() {
    const prevIdx = lastSyncedStageIndex;
    const idx = clamp(Number(state.selectedStageIndex) || 0, 0, 3);
    const stageChanged = prevIdx !== -1 && idx !== prevIdx;
    lastSyncedStageIndex = idx;
    state.selectedStageIndex = idx;
    const reduceMotion = prefersReducedMotion();

    if (el.howStageButtons && el.howStageButtons.length) {
      el.howStageButtons.forEach((btn, i) => {
        const active = i === idx;
        btn.classList.toggle("is-selected", active);
        btn.setAttribute("aria-pressed", String(active));
      });
    }

    const segDelta = stageChanged ? Math.abs(idx - prevIdx) : 0;
    const segStepMs = segDelta > 0 ? Math.round(260 / segDelta) : 140;
    for (let i = 0; i < 4; i += 1) {
      const nodeEl = document.getElementById(`busNode${i}`);
      if (nodeEl) {
        if (stageChanged && !reduceMotion && i === idx && idx > prevIdx) {
          const arrivalDelay = Math.max(0, Math.round((idx - prevIdx - 1) * segStepMs * 0.92 + segStepMs * 0.35));
          nodeEl.style.transitionDelay = `${arrivalDelay}ms`;
        } else {
          nodeEl.style.transitionDelay = "0ms";
        }
        nodeEl.classList.toggle("is-active", i === idx);
      }
      if (i < 3) {
        const segEl = document.getElementById(`busSeg${i}`);
        if (segEl) {
          const willBeLit = i < idx;
          if (stageChanged && !reduceMotion && segDelta > 0) {
            if (willBeLit && i >= prevIdx) {
              segEl.style.transitionDuration = `${segStepMs}ms`;
              segEl.style.transitionDelay = `${Math.round((i - prevIdx) * segStepMs * 0.9)}ms`;
            } else if (!willBeLit && i < prevIdx) {
              segEl.style.transitionDuration = `${segStepMs}ms`;
              segEl.style.transitionDelay = `${Math.round((prevIdx - 1 - i) * segStepMs * 0.9)}ms`;
            } else {
              segEl.style.transitionDuration = "";
              segEl.style.transitionDelay = "0ms";
            }
          } else {
            segEl.style.transitionDuration = "";
            segEl.style.transitionDelay = "0ms";
          }
          segEl.classList.toggle("is-lit", willBeLit);
        }
      }
    }

    if (el.howStageTitle) el.howStageTitle.textContent = tr(`how.stage${idx}Title`);
    if (el.howStageDesc) el.howStageDesc.textContent = tr(`how.stage${idx}Desc`);
    if (el.howStageSpec) el.howStageSpec.textContent = tr(`how.stage${idx}Spec`);
    if (stageCopySwapTimer !== null) {
      window.clearTimeout(stageCopySwapTimer);
      stageCopySwapTimer = null;
    }
    stageCopyAnims.forEach((anim) => {
      try {
        anim.cancel();
      } catch (_e) {
        // Ignore cancelled animation cleanup errors
      }
    });
    stageCopyAnims = [];

    const copyTargets = [el.howStageTitle, el.howStageDesc, el.howStageSpec].filter(
      (n) => n && typeof n.animate === "function"
    );
    if (stageChanged && copyTargets.length > 0) {
      const totalMs = reduceMotion ? 120 : 180;
      copyTargets.forEach((node) => {
        node.style.opacity = "";
        const anim = node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          {
            duration: totalMs,
            fill: "backwards",
            easing: "cubic-bezier(0.16, 1, 0.3, 1)"
          }
        );
        stageCopyAnims.push(anim);
      });
    }

    if (el.howStageLiveStatus) {
      if (state.mode === "simulation") {
        el.howStageLiveStatus.setAttribute("data-state", "sim");
        el.howStageLiveStatus.textContent = tr("how.stageLiveSim");
      } else if (state.hwTransport === "local_http") {
        const conn = state.localHttpConnState;
        if (conn === "online") {
          el.howStageLiveStatus.setAttribute("data-state", "online");
          el.howStageLiveStatus.textContent = tr("how.stageLiveOnline", {
            transportKey: "monitoring.hwTransportHttpLabel"
          });
        } else if (conn === "connecting") {
          el.howStageLiveStatus.setAttribute("data-state", "connecting");
          el.howStageLiveStatus.textContent = tr("how.stageLiveConnecting", {
            transportKey: "monitoring.hwTransportHttpLabel"
          });
        } else {
          el.howStageLiveStatus.setAttribute("data-state", "offline");
          el.howStageLiveStatus.textContent = tr("how.stageLiveOffline");
        }
      } else {
        const conn = state.mqttConnState;
        if (conn === "online") {
          el.howStageLiveStatus.setAttribute("data-state", "online");
          el.howStageLiveStatus.textContent = tr("how.stageLiveOnline", {
            transportKey: "monitoring.hwTransportMqttLabel"
          });
        } else if (conn === "connecting") {
          el.howStageLiveStatus.setAttribute("data-state", "connecting");
          el.howStageLiveStatus.textContent = tr("how.stageLiveConnecting", {
            transportKey: "monitoring.hwTransportMqttLabel"
          });
        } else {
          el.howStageLiveStatus.setAttribute("data-state", "offline");
          el.howStageLiveStatus.textContent = tr("how.stageLiveOffline");
        }
      }
    }
  }

  let signalBusObserver = null;
  function initInteractiveStages() {
    if (!el.howStageButtons || !el.howStageButtons.length) return;
    el.howStageButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const rawIdx = Number(btn.getAttribute("data-stage-index"));
        if (!Number.isFinite(rawIdx)) return;
        state.selectedStageIndex = clamp(rawIdx, 0, 3);
        syncHowStageDetail();
      });
    });

    const busEl = document.getElementById("signalBusDiagram");
    if (busEl && "IntersectionObserver" in window && !signalBusObserver) {
      signalBusObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            busEl.classList.toggle("is-offscreen", !entry.isIntersecting);
          });
        },
        { threshold: 0.02 }
      );
      signalBusObserver.observe(busEl);
    }

    syncHowStageDetail();
  }

  function showToast(level, msgKey, params, options) {
    if (!el.toastRegion) return;
    const message = tr(msgKey, params || {});
    if (!message) return;
    const opts = options || {};

    while (el.toastRegion.children.length >= 3) {
      el.toastRegion.removeChild(el.toastRegion.firstElementChild);
    }

    const item = document.createElement("div");
    item.className = "toast-item";
    item.setAttribute("data-level", level || "info");
    item.setAttribute("role", level === "error" || level === "warn" ? "alert" : "status");

    const dot = document.createElement("span");
    dot.className = "toast-dot";
    dot.setAttribute("aria-hidden", "true");

    const msgWrap = document.createElement("span");
    msgWrap.className = "toast-msg";
    const msgText = document.createElement("span");
    msgText.textContent = message;
    msgWrap.appendChild(msgText);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", tr("monitoring.toastCloseAria"));
    closeBtn.textContent = "×";

    let timerId = null;
    const dismiss = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (item.parentNode) {
        item.parentNode.removeChild(item);
      }
    };

    const scheduleAutoDismiss = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      const ttlMs = opts.actionLabel ? 6500 : 4200;
      timerId = window.setTimeout(dismiss, ttlMs);
    };

    if (opts.actionLabel && typeof opts.onAction === "function") {
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "toast-action";
      actionBtn.textContent = opts.actionLabel;
      actionBtn.addEventListener("click", () => {
        dismiss();
        opts.onAction();
      });
      msgWrap.appendChild(actionBtn);
    }

    item.appendChild(dot);
    item.appendChild(msgWrap);
    item.appendChild(closeBtn);
    el.toastRegion.appendChild(item);

    closeBtn.addEventListener("click", dismiss);
    const pauseTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };
    item.addEventListener("mouseenter", pauseTimer);
    item.addEventListener("focusin", pauseTimer);
    item.addEventListener("mouseleave", scheduleAutoDismiss);
    item.addEventListener("focusout", scheduleAutoDismiss);
    scheduleAutoDismiss();
  }

  /* ------------------------------------------------------------------------
     Format & Configuration Utilities
     ------------------------------------------------------------------------ */
  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds]
      .map((val) => String(val).padStart(2, "0"))
      .join(":");
  }

  function formatClock(dateObj) {
    const d = dateObj || new Date();
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function parseFiniteNumber(value) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") {
      return null;
    }
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : null;
  }

  function getMqttConfig() {
    const userCfg = window.KNEE_CPM_MQTT_CONFIG || {};
    const userTopics = userCfg.topics || {};
    const parsedTimeout = parseFiniteNumber(userCfg.ackTimeoutMs);
    const ackTimeoutMs =
      parsedTimeout !== null && parsedTimeout >= 1000
        ? Math.floor(parsedTimeout)
        : DEFAULT_ACK_TIMEOUT_MS;

    return {
      url: typeof userCfg.url === "string" && userCfg.url.trim() ? userCfg.url.trim() : "",
      host: userCfg.host || DEFAULT_MQTT_CONFIG.host,
      port: userCfg.port || DEFAULT_MQTT_CONFIG.port,
      path: userCfg.path || DEFAULT_MQTT_CONFIG.path,
      protocol: userCfg.protocol || DEFAULT_MQTT_CONFIG.protocol,
      username: userCfg.username || DEFAULT_MQTT_CONFIG.username,
      password: typeof userCfg.password === "string" ? userCfg.password : "",
      ackTimeoutMs,
      topics: {
        telemetry: userTopics.telemetry || DEFAULT_MQTT_CONFIG.topics.telemetry,
        status: userTopics.status || DEFAULT_MQTT_CONFIG.topics.status,
        ack: userTopics.ack || DEFAULT_MQTT_CONFIG.topics.ack
      }
    };
  }

  function buildBrokerUrl(cfg) {
    if (cfg.url) return cfg.url;
    const normalizedPath = cfg.path.startsWith("/") ? cfg.path : `/${cfg.path}`;
    return `${cfg.protocol}://${cfg.host}:${cfg.port}${normalizedPath}`;
  }

  /* ------------------------------------------------------------------------
     Bilingual Activity Ledger
     ------------------------------------------------------------------------ */
  const TAG_KEYS = {
    info: "monitoring.tagInfo",
    start: "monitoring.tagStart",
    stop: "monitoring.tagStop",
    cycle: "monitoring.tagCycle",
    reset: "monitoring.tagReset",
    mqtt: "monitoring.tagMqtt",
    ack: "monitoring.tagAck",
    warn: "monitoring.tagWarn"
  };

  function resolveEntryText(entry) {
    if (!entry) return "";
    return tr(entry.key, entry.params);
  }

  function renderActivityLog() {
    if (!el.activityList) return;
    el.activityList.innerHTML = "";

    if (state.activityLogs.length === 0) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "ledger-empty";
      emptyLi.textContent =
        (state.ledgerClearedInMode || state.mode) === "mqtt"
          ? tr("monitoring.ledgerClearedMqtt")
          : tr("monitoring.ledgerClearedSim");
      el.activityList.appendChild(emptyLi);
      return;
    }

    const fragment = document.createDocumentFragment();
    state.activityLogs.forEach((entry) => {
      const li = document.createElement("li");
      li.className = "ledger-row";

      const timeSpan = document.createElement("span");
      timeSpan.className = "ledger-time";
      timeSpan.textContent = entry.timeStr;

      const codeSpan = document.createElement("span");
      codeSpan.className = "ledger-code";
      codeSpan.setAttribute("data-type", entry.type);
      codeSpan.textContent = tr(TAG_KEYS[entry.type] || "monitoring.tagInfo");

      const msgSpan = document.createElement("span");
      msgSpan.className = "ledger-msg";
      msgSpan.textContent = resolveEntryText(entry);

      li.appendChild(timeSpan);
      li.appendChild(codeSpan);
      li.appendChild(msgSpan);
      fragment.appendChild(li);
    });
    el.activityList.appendChild(fragment);
  }

  function addActivityLog(type, keyOrText, params) {
    state.ledgerClearedInMode = null;
    state.activityLogs.unshift({
      timeStr: formatClock(new Date()),
      type,
      key: keyOrText,
      params: params || null
    });

    if (state.activityLogs.length > MAX_HISTORY_ITEMS) {
      state.activityLogs.length = MAX_HISTORY_ITEMS;
    }

    renderActivityLog();
  }

  const confirmArmTimers = new WeakMap();

  function disarmConfirmButton(btn, labelKey) {
    if (!btn) return;
    const tid = confirmArmTimers.get(btn);
    if (tid) {
      window.clearTimeout(tid);
      confirmArmTimers.delete(btn);
    }
    btn.removeAttribute("data-confirm");
    if (labelKey) {
      const spanTarget = btn.querySelector("[data-i18n]") || btn;
      spanTarget.textContent = tr(labelKey);
    }
  }

  function disarmAllConfirmations() {
    disarmConfirmButton(el.clearHistoryBtn, "monitoring.clearBtn");
    disarmConfirmButton(el.calibrateZeroBtn, "monitoring.calibrateZeroBtn");
    disarmConfirmButton(el.resetBtn, "monitoring.resetLabel");
  }

  function armConfirmButton(btn, defaultKey, confirmKey) {
    if (!btn) return false;
    if (btn.getAttribute("data-confirm") === "true") {
      disarmConfirmButton(btn, defaultKey);
      return true;
    }
    btn.setAttribute("data-confirm", "true");
    const spanTarget = btn.querySelector("[data-i18n]") || btn;
    spanTarget.textContent = tr(confirmKey);
    const tid = window.setTimeout(() => disarmConfirmButton(btn, defaultKey), 4500);
    confirmArmTimers.set(btn, tid);
    return false;
  }

  function clearActivityLog() {
    if (!state.activityLogs.length) return;
    const confirmed = armConfirmButton(
      el.clearHistoryBtn,
      "monitoring.clearBtn",
      "monitoring.clearConfirmBtn"
    );
    if (!confirmed) return;

    const backupLogs = state.activityLogs.slice();
    const prevClearedMode = state.ledgerClearedInMode;
    state.activityLogs = [];
    state.ledgerClearedInMode = state.mode;
    renderActivityLog();
    showToast(
      "warn",
      "monitoring.toastLogCleared",
      {},
      {
        actionLabel: tr("monitoring.undoBtn"),
        onAction: () => {
          if (state.activityLogs.length === 0) {
            state.activityLogs = backupLogs;
            state.ledgerClearedInMode = prevClearedMode;
          } else {
            state.activityLogs = state.activityLogs.concat(backupLogs).slice(0, MAX_HISTORY_ITEMS);
          }
          renderActivityLog();
          showToast("ok", "monitoring.toastLogRestored");
        }
      }
    );
  }

  /* ------------------------------------------------------------------------
     Second-Order Spring Kinematics & Real Velocity Readout
     ------------------------------------------------------------------------ */
  function resetTelemetryVelocity() {
    telemetryVel.degPerSec = null;
    telemetryVel.prevAngle = null;
    telemetryVel.prevAtMs = 0;
  }

  function updateTelemetryVelocity(angleDeg, nowMs) {
    if (!Number.isFinite(angleDeg)) {
      resetTelemetryVelocity();
      return;
    }
    if (telemetryVel.prevAngle !== null && telemetryVel.prevAtMs > 0) {
      const dtSec = (nowMs - telemetryVel.prevAtMs) / 1000;
      if (dtSec >= 0.04 && dtSec <= 4.0) {
        const deriv = (angleDeg - telemetryVel.prevAngle) / dtSec;
        telemetryVel.degPerSec = Math.abs(deriv) < 0.08 ? 0 : clamp(deriv, -240, 240);
      } else if (dtSec > 4.0) {
        telemetryVel.degPerSec = 0;
      }
    } else {
      telemetryVel.degPerSec = 0;
    }
    telemetryVel.prevAngle = angleDeg;
    telemetryVel.prevAtMs = nowMs;
  }

  function syncVelocityAndMotionChrome(velDegPerSec, isActiveMotion) {
    if (el.goniometerVelocityVal) {
      if (velDegPerSec === null || !Number.isFinite(velDegPerSec)) {
        el.goniometerVelocityVal.textContent = "-- °/s";
        el.goniometerVelocityVal.setAttribute("data-moving", "false");
      } else {
        const rounded = Math.abs(velDegPerSec) < 0.05 ? 0 : velDegPerSec;
        const prefix = rounded > 0 ? "+" : "";
        el.goniometerVelocityVal.textContent = `${prefix}${rounded.toFixed(1)} °/s`;
        el.goniometerVelocityVal.setAttribute("data-moving", String(Math.abs(rounded) >= 0.4 || isActiveMotion));
      }
    }
    if (el.monitoringKinematicsZone) {
      el.monitoringKinematicsZone.setAttribute("data-active-motion", String(Boolean(isActiveMotion)));
    }
  }

  function cancelVisualAngleTween() {
    if (visualAnim.rafId !== null) {
      window.cancelAnimationFrame(visualAnim.rafId);
      visualAnim.rafId = null;
    }
    visualAnim.velocity = 0;
    visualAnim.lastFrameMs = 0;
  }

  function prefersReducedMotion() {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function applyVisualAngleNow(angleDeg) {
    visualAnim.currentAngle = angleDeg;
    if (state.mode === "mqtt" && !state.importedHistory) {
      const hasVal =
        state.hwTransport === "local_http"
          ? state.localHttpConnState === "online" &&
            state.localHttpMonitoring === true &&
            state.localHttpMagnet === true &&
            state.localHttpAngle !== null
          : state.mqttHasTelemetry;
      if (hasVal) {
        el.angleValue.textContent = angleDeg.toFixed(1);
        if (el.homeSnapshotAngle) {
          el.homeSnapshotAngle.textContent = angleDeg.toFixed(1);
        }
        updateKneeDiagram(angleDeg, { hasData: true, rawAngle: angleDeg });
      }
    } else {
      updateKneeDiagram(angleDeg, { hasData: true, rawAngle: angleDeg });
    }
  }

  function setVisualAngleTarget(nextAngleDeg) {
    const safeTarget = Number.isFinite(nextAngleDeg)
      ? clamp(nextAngleDeg, MIN_TELEMETRY_ANGLE, MAX_TELEMETRY_ANGLE)
      : 0;
    if (prefersReducedMotion() || (Math.abs(safeTarget - visualAnim.currentAngle) < 0.04 && Math.abs(visualAnim.velocity) < 0.25)) {
      cancelVisualAngleTween();
      visualAnim.targetAngle = safeTarget;
      applyVisualAngleNow(safeTarget);
      return;
    }

    visualAnim.targetAngle = safeTarget;
    if (visualAnim.rafId !== null) return;

    visualAnim.lastFrameMs = performance.now();

    const tick = (now) => {
      const hasHwVal =
        state.hwTransport === "local_http"
          ? state.localHttpConnState === "online" &&
            state.localHttpMonitoring === true &&
            state.localHttpMagnet === true
          : state.mqttHasTelemetry;
      if (state.mode !== "mqtt" || !hasHwVal || state.importedHistory) {
        cancelVisualAngleTween();
        return;
      }

      const rawDt = Math.max(0.001, (now - visualAnim.lastFrameMs) / 1000);
      visualAnim.lastFrameMs = now;
      const dt = Math.min(rawDt, 0.045);
      const subSteps = dt > 0.022 ? 2 : 1;
      const h = dt / subSteps;

      for (let i = 0; i < subSteps; i += 1) {
        const disp = visualAnim.targetAngle - visualAnim.currentAngle;
        const accel = disp * visualAnim.stiffness - visualAnim.velocity * visualAnim.damping;
        visualAnim.velocity += accel * h;
        visualAnim.currentAngle += visualAnim.velocity * h;
      }

      const settled =
        Math.abs(visualAnim.targetAngle - visualAnim.currentAngle) < 0.03 &&
        Math.abs(visualAnim.velocity) < 0.25;

      if (settled) {
        visualAnim.velocity = 0;
        visualAnim.rafId = null;
        applyVisualAngleNow(visualAnim.targetAngle);
      } else {
        applyVisualAngleNow(visualAnim.currentAngle);
        visualAnim.rafId = window.requestAnimationFrame(tick);
      }
    };

    visualAnim.rafId = window.requestAnimationFrame(tick);
  }

  function normalizeMotorState(raw) {
    if (typeof raw !== "string") return null;
    const upper = raw.trim().toUpperCase();
    return VALID_MOTOR_STATES.has(upper) ? upper : null;
  }

  function isMovingMotorState(motorStateStr) {
    return motorStateStr === "MOVING_FORWARD" || motorStateStr === "MOVING_REVERSE";
  }

  function hwToClinical(hwAngle) {
    return hwAngle - HW_MIN_ANGLE;
  }

  function clinicalToHw(clinAngle) {
    return HW_MIN_ANGLE + clinAngle;
  }

  function formatDurationShort(totalSec) {
    const safeSec = Math.max(0, Math.floor(Number(totalSec) || 0));
    const hrs = Math.floor(safeSec / 3600);
    const mins = Math.floor((safeSec % 3600) / 60);
    const secs = safeSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function loadSessionHistory() {
    try {
      if (!window.localStorage) return [];
      const raw = window.localStorage.getItem(SESSION_HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(0, MAX_SESSION_HISTORY_ITEMS) : [];
    } catch (_err) {
      return [];
    }
  }

  function persistSessionHistory() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(
          SESSION_HISTORY_STORAGE_KEY,
          JSON.stringify(state.sessionHistory.slice(0, MAX_SESSION_HISTORY_ITEMS))
        );
      }
    } catch (_err) {
      // Ignore storage errors
    }
  }

  function recordTherapySessionHistory(entry) {
    if (!entry) return;
    const item = {
      id: Date.now(),
      endedAtIso: new Date().toISOString(),
      sourceKey: entry.sourceKey || "monitoring.sourceSimLabel",
      romText: entry.romText || "0°–90°",
      cyclesText: entry.cyclesText || "0/0",
      durationSec: Math.max(0, Math.floor(Number(entry.durationSec) || 0)),
      status: String(entry.status || "STOPPED").toUpperCase(),
      speedText: entry.speedText || "100%"
    };
    state.sessionHistory.unshift(item);
    if (state.sessionHistory.length > MAX_SESSION_HISTORY_ITEMS) {
      state.sessionHistory.length = MAX_SESSION_HISTORY_ITEMS;
    }
    persistSessionHistory();
    renderSessionHistory();
    showToast("info", "monitoring.toastSessionRecorded", { status: item.status });
  }

  function clearSessionHistoryList() {
    state.sessionHistory = [];
    persistSessionHistory();
    renderSessionHistory();
    showToast("info", "monitoring.toastHistoryCleared");
  }

  function getTherapyStatusTagState(statusUpper) {
    const s = String(statusUpper || "IDLE").toUpperCase();
    if (s === "RUNNING") return "running";
    if (s === "PAUSED") return "paused";
    if (s === "COMPLETED") return "completed";
    if (s === "STOPPED") return "stopped";
    if (s === "FAULT" || s === "OFFLINE") return "error";
    if (s === "READY") return "ready";
    return "idle";
  }

  function renderSessionHistory() {
    if (!el.sessionHistoryBody || !el.sessionHistoryEmpty || !el.sessionHistoryTableWrap) return;
    const list = state.sessionHistory || [];
    el.sessionHistoryEmpty.hidden = list.length > 0;
    el.sessionHistoryTableWrap.hidden = list.length === 0;
    if (el.clearSessionHistoryBtn) {
      el.clearSessionHistoryBtn.disabled = list.length === 0;
    }
    if (list.length === 0) {
      el.sessionHistoryBody.innerHTML = "";
      return;
    }
    el.sessionHistoryBody.innerHTML = "";
    list.forEach((row) => {
      const trEl = document.createElement("tr");
      const dt = new Date(row.endedAtIso);
      const clock = Number.isFinite(dt.getTime()) ? formatClock(dt) : "--:--:--";

      const cells = [
        clock,
        tr(row.sourceKey),
        row.romText,
        row.cyclesText,
        formatDurationShort(row.durationSec)
      ];
      cells.forEach((txt, idx) => {
        const td = document.createElement("td");
        if (idx === 0 || idx === 2 || idx === 3 || idx === 4) td.className = "mono-val";
        td.textContent = txt;
        trEl.appendChild(td);
      });

      const statusTd = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = "state-tag";
      pill.setAttribute("data-state", getTherapyStatusTagState(row.status));
      pill.textContent = row.status;
      statusTd.appendChild(pill);
      trEl.appendChild(statusTd);

      el.sessionHistoryBody.appendChild(trEl);
    });
  }

  function parseStrictIntInRange(rawValue, minVal, maxVal) {
    const text = String(rawValue === null || rawValue === undefined ? "" : rawValue).trim();
    if (!/^-?\d+$/.test(text)) {
      return null;
    }
    const num = Number(text);
    if (!Number.isInteger(num) || num < minVal || num > maxVal) {
      return null;
    }
    return num;
  }

  function validateHwCpmInputs() {
    const minClin = parseStrictIntInRange(el.hwCpmMinInput ? el.hwCpmMinInput.value : state.hwCpmMinDeg, 0, 89);
    if (minClin === null) {
      return { ok: false, key: "monitoring.errCpmMinInvalid", params: {} };
    }
    const maxClin = parseStrictIntInRange(el.hwCpmMaxInput ? el.hwCpmMaxInput.value : state.hwCpmMaxDeg, 1, 90);
    if (maxClin === null) {
      return { ok: false, key: "monitoring.errCpmMaxInvalid", params: {} };
    }
    if (minClin >= maxClin) {
      return { ok: false, key: "monitoring.errCpmBoundsOrder", params: { min: minClin, max: maxClin } };
    }
    const cycles = parseStrictIntInRange(el.hwCpmCyclesInput ? el.hwCpmCyclesInput.value : state.hwCpmCycles, 1, CPM_MAX_CYCLES);
    if (cycles === null) {
      return { ok: false, key: "monitoring.errCpmCyclesInvalid", params: {} };
    }
    const flexPauseSec = parseStrictIntInRange(el.hwCpmFlexPauseInput ? el.hwCpmFlexPauseInput.value : state.hwCpmFlexPauseSec, 0, CPM_MAX_PAUSE_SEC);
    const extPauseSec = parseStrictIntInRange(el.hwCpmExtPauseInput ? el.hwCpmExtPauseInput.value : state.hwCpmExtPauseSec, 0, CPM_MAX_PAUSE_SEC);
    if (flexPauseSec === null || extPauseSec === null) {
      return { ok: false, key: "monitoring.errCpmPauseInvalid", params: {} };
    }
    const durationMin = parseStrictIntInRange(el.hwCpmDurationMinInput ? el.hwCpmDurationMinInput.value : state.hwCpmDurationMin, 0, 60);
    if (durationMin === null) {
      return { ok: false, key: "monitoring.errCpmDurationInvalid", params: {} };
    }
    const speedPct = parseStrictIntInRange(el.hwSpeedSlider ? el.hwSpeedSlider.value : state.hwSpeedPct, HW_SPEED_MIN_PCT, HW_SPEED_MAX_PCT);
    if (speedPct === null) {
      return { ok: false, key: "monitoring.errSpeedInvalid", params: {} };
    }
    return {
      ok: true,
      minClin,
      maxClin,
      minHw: clinicalToHw(minClin),
      maxHw: clinicalToHw(maxClin),
      cycles,
      flexPauseSec,
      extPauseSec,
      durationMin,
      durationSec: durationMin * 60,
      speedPct
    };
  }

  function buildSoftFlexSequence(startAngle, endAngle, stepAngle) {
    const seq = [startAngle];
    if (startAngle === endAngle || stepAngle < 1) return seq;
    let cur = startAngle;
    if (startAngle < endAngle) {
      while (cur < endAngle) {
        cur = Math.min(endAngle, cur + stepAngle);
        seq.push(cur);
      }
    } else {
      while (cur > endAngle) {
        cur = Math.max(endAngle, cur - stepAngle);
        seq.push(cur);
      }
    }
    return seq;
  }

  function validateHwSoftFlexInputs() {
    const startAngle = parseStrictIntInRange(
      el.hwSoftStartInput ? el.hwSoftStartInput.value : state.hwSoftStartDeg,
      HW_MIN_ANGLE,
      HW_MAX_ANGLE
    );
    const endAngle = parseStrictIntInRange(
      el.hwSoftEndInput ? el.hwSoftEndInput.value : state.hwSoftEndDeg,
      HW_MIN_ANGLE,
      HW_MAX_ANGLE
    );
    if (startAngle === null || endAngle === null || startAngle === endAngle) {
      return { ok: false, key: "monitoring.errSoftBoundsInvalid", params: {} };
    }
    const stepAngle = parseStrictIntInRange(
      el.hwSoftStepInput ? el.hwSoftStepInput.value : state.hwSoftStepDeg,
      1,
      SOFT_FLEX_MAX_STEP_DEG
    );
    if (stepAngle === null) {
      return { ok: false, key: "monitoring.errSoftStepInvalid", params: {} };
    }
    const pauseSec = parseStrictIntInRange(
      el.hwSoftPauseInput ? el.hwSoftPauseInput.value : state.hwSoftPauseSec,
      0,
      SOFT_FLEX_MAX_PAUSE_SEC
    );
    if (pauseSec === null) {
      return { ok: false, key: "monitoring.errSoftPauseInvalid", params: {} };
    }
    const speedPct = parseStrictIntInRange(
      el.hwSpeedSlider ? el.hwSpeedSlider.value : state.hwSpeedPct,
      HW_SPEED_MIN_PCT,
      HW_SPEED_MAX_PCT
    );
    if (speedPct === null) {
      return { ok: false, key: "monitoring.errSpeedInvalid", params: {} };
    }
    const sequence = buildSoftFlexSequence(startAngle, endAngle, stepAngle);
    return {
      ok: true,
      startAngle,
      endAngle,
      stepAngle,
      pauseSec,
      speedPct,
      totalSteps: sequence.length,
      sequence
    };
  }

  function parseStrictHardwareTargetAngle(rawValue) {
    const text = String(rawValue === null || rawValue === undefined ? "" : rawValue).trim();
    if (!/^-?\d+$/.test(text)) {
      return null;
    }
    const num = Number(text);
    if (!Number.isInteger(num) || num < HW_MIN_ANGLE || num > HW_MAX_ANGLE) {
      return null;
    }
    return num;
  }

  function resolveActuatorView(motorStateStr, targetAngleVal, connState, fallbackActive) {
    const normalizedState = normalizeMotorState(motorStateStr);
    const hasTarget = typeof targetAngleVal === "number" && Number.isFinite(targetAngleVal);
    const targetText = hasTarget ? targetAngleVal.toFixed(0) : "--";

    if (connState === "offline" || normalizedState === "OFFLINE") {
      return {
        isMoving: false,
        badgeState: "offline",
        badgeText: tr("monitoring.actuatorBadgeOffline"),
        noteText: tr("monitoring.actuatorNoteOffline")
      };
    }

    if (normalizedState === "MOVING_FORWARD" || normalizedState === "MOVING_REVERSE" || fallbackActive) {
      const dirLabel =
        normalizedState === "MOVING_FORWARD"
          ? "FORWARD"
          : normalizedState === "MOVING_REVERSE"
            ? "REVERSE"
            : "ACTIVE";
      return {
        isMoving: true,
        badgeState: "running",
        badgeText: tr("monitoring.actuatorBadgeRunning"),
        noteText: tr("monitoring.actuatorNoteRunning", { target: targetText, dir: dirLabel })
      };
    }

    if (normalizedState === "TARGET_REACHED") {
      return {
        isMoving: false,
        badgeState: "online",
        badgeText: tr("monitoring.actuatorBadgeTargetReached"),
        noteText: tr("monitoring.actuatorNoteTargetReached", { target: targetText })
      };
    }

    if (normalizedState === "TIMEOUT_STOP") {
      return {
        isMoving: false,
        badgeState: "error",
        badgeText: tr("monitoring.actuatorBadgeTimeoutStop"),
        noteText: tr("monitoring.actuatorNoteTimeoutStop", { target: targetText })
      };
    }

    if (normalizedState === "FAULT_STOP") {
      return {
        isMoving: false,
        badgeState: "error",
        badgeText: tr("monitoring.actuatorBadgeFaultStop"),
        noteText: tr("monitoring.actuatorNoteFaultStop")
      };
    }

    if (normalizedState === "IDLE" || connState === "online") {
      const isTech = state.audience === "technical";
      return {
        isMoving: false,
        badgeState: "idle",
        badgeText: tr("monitoring.actuatorBadgeNotInstalled"),
        noteText: isTech
          ? tr("monitoring.actuatorNoteNotInstalledTech")
          : tr("monitoring.actuatorNoteNotInstalledPublic")
      };
    }

    return {
      isMoving: false,
      badgeState: "waiting",
      badgeText: tr("monitoring.actuatorBadgeAwaiting"),
      noteText: tr("monitoring.actuatorNoteAwaiting")
    };
  }

  function updateKneeDiagram(angleDeg, options) {
    const opts = options || {};
    const hasData = opts.hasData !== false;
    const rawVal = opts.rawAngle !== undefined ? opts.rawAngle : angleDeg;
    const isHw = state.mode === "mqtt";

    // Unify HMI visual scale onto clinical 0°–90° across Simulation and Hardware modes
    const svgTickLabels = ["0°", "30°", "60°", "90°"];
    [el.svgTick0, el.svgTick1, el.svgTick2, el.svgTick3].forEach((tickEl, idx) => {
      if (tickEl && tickEl.textContent !== svgTickLabels[idx]) {
        tickEl.textContent = svgTickLabels[idx];
      }
    });
    [el.romTick0, el.romTick1, el.romTick2, el.romTick3].forEach((tickEl, idx) => {
      if (tickEl && tickEl.textContent !== svgTickLabels[idx]) {
        tickEl.textContent = svgTickLabels[idx];
      }
    });
    if (el.romRuler) {
      el.romRuler.setAttribute("aria-label", tr("monitoring.romAria"));
    }
    if (el.kneeSvg) {
      el.kneeSvg.setAttribute("aria-label", tr("monitoring.diagramAriaSim"));
    }

    const safeClinicalAngle =
      !hasData || angleDeg === null || angleDeg === undefined ? MIN_KNEE_ANGLE : angleDeg;
    const clampedAngle = clamp(safeClinicalAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
    const rotTransform = `rotate(${clampedAngle.toFixed(2)} ${KNEE_CX} ${KNEE_CY})`;

    if (el.kneeSvg) {
      el.kneeSvg.setAttribute("data-has-data", hasData ? "true" : "false");
    }
    if (el.tibiaRig) {
      el.tibiaRig.setAttribute("transform", rotTransform);
    }
    if (el.hingeRotor) {
      el.hingeRotor.setAttribute("transform", rotTransform);
    }

    const rad = (clampedAngle * Math.PI) / 180;
    let minRefAngle = clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
    let maxRefAngle = clamp(state.maxAngle, minRefAngle, MAX_SCALE_ANGLE);
    if (isHw) {
      const isLocal = state.hwTransport === "local_http";
      const hwMode = isLocal ? state.localHttpTherapyMode : state.mqttTherapyMode;
      const hwMin = isLocal ? state.localHttpMinAngle : state.mqttMinAngle;
      const hwMax = isLocal ? state.localHttpMaxAngle : state.mqttMaxAngle;
      const hwTgt = isLocal
        ? (state.localHttpTargetAngle !== null ? state.localHttpTargetAngle : state.hwTargetAngle)
        : (state.mqttTargetAngle !== null ? state.mqttTargetAngle : state.hwTargetAngle);

      if ((hwMode === "cpm" || hwMode === "soft_flex") && hwMin !== null && hwMax !== null) {
        minRefAngle = clamp(hwToClinical(hwMin), MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
        maxRefAngle = clamp(hwToClinical(hwMax), minRefAngle, MAX_SCALE_ANGLE);
      } else if (state.hwSubMode === "soft_flex") {
        const sLow = Math.min(state.hwSoftStartDeg, state.hwSoftEndDeg);
        const sHigh = Math.max(state.hwSoftStartDeg, state.hwSoftEndDeg);
        minRefAngle = clamp(hwToClinical(sLow), MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
        maxRefAngle = clamp(hwToClinical(sHigh), minRefAngle, MAX_SCALE_ANGLE);
      } else if (state.hwSubMode === "cpm") {
        minRefAngle = clamp(state.hwCpmMinDeg, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
        maxRefAngle = clamp(state.hwCpmMaxDeg, minRefAngle, MAX_SCALE_ANGLE);
      } else {
        minRefAngle = 0;
        maxRefAngle = clamp(hwToClinical(hwTgt), MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
      }
    }
    const minRad = (minRefAngle * Math.PI) / 180;
    const maxRad = (maxRefAngle * Math.PI) / 180;

    const tipX = KNEE_CX + TIBIA_LENGTH * Math.cos(rad);
    const tipY = KNEE_CY + TIBIA_LENGTH * Math.sin(rad);

    el.tibiaArm.setAttribute("x2", tipX.toFixed(2));
    el.tibiaArm.setAttribute("y2", tipY.toFixed(2));
    el.tibiaGlow.setAttribute("x2", tipX.toFixed(2));
    el.tibiaGlow.setAttribute("y2", tipY.toFixed(2));
    el.ankleJoint.setAttribute("cx", tipX.toFixed(2));
    el.ankleJoint.setAttribute("cy", tipY.toFixed(2));

    if (maxRefAngle - minRefAngle < 0.5) {
      el.targetArcPath.setAttribute("d", "");
    } else {
      const startArcX = KNEE_CX + TARGET_ARC_RADIUS * Math.cos(minRad);
      const startArcY = KNEE_CY + TARGET_ARC_RADIUS * Math.sin(minRad);
      const endArcX = KNEE_CX + TARGET_ARC_RADIUS * Math.cos(maxRad);
      const endArcY = KNEE_CY + TARGET_ARC_RADIUS * Math.sin(maxRad);
      el.targetArcPath.setAttribute(
        "d",
        `M ${startArcX.toFixed(2)} ${startArcY.toFixed(2)} A ${TARGET_ARC_RADIUS} ${TARGET_ARC_RADIUS} 0 0 1 ${endArcX.toFixed(2)} ${endArcY.toFixed(2)}`
      );
    }

    if (!hasData || clampedAngle < 0.6) {
      el.activeArcPath.setAttribute("d", "");
      if (el.activeTrianglePath) {
        el.activeTrianglePath.setAttribute("d", "");
      }
      if (el.activeRefRay) {
        el.activeRefRay.classList.remove("is-visible");
      }
    } else {
      const arcX = KNEE_CX + ACTIVE_ARC_RADIUS * Math.cos(rad);
      const arcY = KNEE_CY + ACTIVE_ARC_RADIUS * Math.sin(rad);
      el.activeArcPath.setAttribute(
        "d",
        `M ${KNEE_CX} ${KNEE_CY} L ${KNEE_CX + ACTIVE_ARC_RADIUS} ${KNEE_CY} A ${ACTIVE_ARC_RADIUS} ${ACTIVE_ARC_RADIUS} 0 0 1 ${arcX.toFixed(2)} ${arcY.toFixed(2)} Z`
      );
      if (el.activeTrianglePath) {
        const triX = KNEE_CX + TRIANGLE_RAY_RADIUS * Math.cos(rad);
        const triY = KNEE_CY + TRIANGLE_RAY_RADIUS * Math.sin(rad);
        el.activeTrianglePath.setAttribute(
          "d",
          `M ${KNEE_CX} ${KNEE_CY} L ${KNEE_CX + TRIANGLE_RAY_RADIUS} ${KNEE_CY} L ${triX.toFixed(2)} ${triY.toFixed(2)} Z`
        );
      }
      if (el.activeRefRay) {
        el.activeRefRay.classList.add("is-visible");
      }
    }

    if (el.rightAngleHint) {
      el.rightAngleHint.setAttribute(
        "data-right-angle",
        hasData && clampedAngle >= 88.5 ? "true" : "false"
      );
    }

    if (el.svgAngleValue) {
      el.svgAngleValue.textContent =
        hasData && Number.isFinite(rawVal) ? `${Number(rawVal).toFixed(1)}°` : "--°";
    }
    if (el.svgPoseLabel) {
      el.svgPoseLabel.textContent = !hasData
        ? tr("monitoring.svgPoseNoData")
        : clampedAngle >= 85
          ? tr("monitoring.svgPoseRightAngle")
          : clampedAngle >= 5
            ? tr("monitoring.svgPoseFlexing")
            : tr("monitoring.svgPoseStraight");
    }

    const fillPct = clamp((clampedAngle / MAX_SCALE_ANGLE) * 100, 0, 100);
    const targetLeftPct = clamp((minRefAngle / MAX_SCALE_ANGLE) * 100, 0, 100);
    const targetWidthPct = clamp(((maxRefAngle - minRefAngle) / MAX_SCALE_ANGLE) * 100, 0, 100 - targetLeftPct);

    el.romTargetZone.style.left = `${targetLeftPct}%`;
    el.romTargetZone.style.width = `${targetWidthPct}%`;
    el.romFillBar.style.transform = `scaleX(${(fillPct / 100).toFixed(4)})`;
    el.romThumb.style.left = `${fillPct}%`;
  }

  /* ------------------------------------------------------------------------
     UI Rendering (SIMULATION MODE vs MQTT MODE + Home Live Snapshot)
     ------------------------------------------------------------------------ */
  function getSimMotionDirection() {
    if (!state.isRunning) {
      if (state.simPhase === "paused") return "paused";
      if (state.simPhase === "completed") return "completed";
      return "idle";
    }
    if (state.simPhase === "dwell_flexion") return "dwell_flexion";
    if (state.simPhase === "dwell_extension") return "dwell_extension";
    if (state.simPhase === "extension") return "extension";
    return "flexion";
  }

  function formatSensorStatusInfo(rawStatus) {
    const isTech = state.audience === "technical";
    if (!rawStatus) {
      return {
        isError: false,
        badgeState: "waiting",
        badgeText: tr("monitoring.sensorWaitBadge"),
        headerText: isTech ? tr("monitoring.sensorWaitHdr") : tr("monitoring.sensorWaitHdrPublic"),
        headerLed: "led-muted",
        detailText: tr("monitoring.sensorWaitDetail")
      };
    }

    const normalized = rawStatus.trim().toLowerCase();
    if (SENSOR_ERROR_KEYWORDS.some((kw) => normalized.includes(kw))) {
      return {
        isError: true,
        badgeState: "error",
        badgeText: tr("monitoring.sensorErrBadge"),
        headerText: isTech
          ? tr("monitoring.sensorErrHdr", { raw: rawStatus.toUpperCase() })
          : tr("monitoring.sensorErrHdrPublic"),
        headerLed: "led-red",
        detailText: tr("monitoring.sensorErrDetail", { raw: rawStatus })
      };
    }

    if (normalized.includes("weak") || normalized.includes("lemah")) {
      return {
        isError: false,
        badgeState: "paused",
        badgeText: tr("monitoring.magnetWeakWarnVal"),
        headerText: isTech ? `AS5600: ${rawStatus.toUpperCase()}` : `SENSOR: ${rawStatus.toUpperCase()}`,
        headerLed: "led-amber",
        detailText: tr("monitoring.sensorOtherDetail", { raw: rawStatus })
      };
    }

    if (normalized === "normal" || normalized === "ok" || normalized === "ready" || normalized === "active") {
      return {
        isError: false,
        badgeState: "online",
        badgeText: tr("monitoring.sensorOkBadge", { raw: rawStatus.toUpperCase() }),
        headerText: isTech
          ? tr("monitoring.sensorOkHdr", { raw: rawStatus.toUpperCase() })
          : tr("monitoring.sensorOkHdrPublic"),
        headerLed: "led-teal",
        detailText: tr("monitoring.sensorOkDetail", { raw: rawStatus })
      };
    }

    return {
      isError: false,
      badgeState: "paused",
      badgeText: rawStatus.toUpperCase(),
      headerText: isTech ? `AS5600: ${rawStatus.toUpperCase()}` : `SENSOR: ${rawStatus.toUpperCase()}`,
      headerLed: "led-amber",
      detailText: tr("monitoring.sensorOtherDetail", { raw: rawStatus })
    };
  }

  function classifyAs5600Condition(opts) {
    const sensorOk = opts.sensorOk !== false;
    const magnetOk = opts.magnetOk !== false;
    const weakFlag = opts.weakFlag === true;
    const strongFlag = opts.strongFlag === true;
    const angleValidFlag = opts.angleValidFlag !== false;
    const rawText = `${opts.magnetStatus || ""} ${opts.sensorStatus || ""}`.trim().toLowerCase();

    if (!sensorOk || rawText.includes("i2c")) {
      return "i2c_error";
    }
    if (strongFlag || rawText.includes("strong") || rawText.includes("kuat") || rawText.includes("mh=1")) {
      return "too_strong";
    }
    if (!magnetOk || rawText.includes("missing") || rawText.includes("not found") || rawText.includes("tidak ditemukan")) {
      return "missing";
    }
    if (!angleValidFlag || SENSOR_ERROR_KEYWORDS.some((kw) => rawText.includes(kw))) {
      return rawText.includes("sensor error") ? "i2c_error" : "invalid";
    }
    if (weakFlag || rawText.includes("weak") || rawText.includes("lemah") || rawText.includes("ml=1")) {
      return "too_weak";
    }
    return "ok";
  }

  function formatCalibrationStatusLabel(calibratedFlag) {
    if (calibratedFlag === true) return tr("common.calibrationSavedNvs");
    if (calibratedFlag === false) return tr("common.calibrationUncalibrated");
    return tr("common.calibrationPending");
  }

  function isMqttCommandPending() {
    return state.mqttCmd.status === "sending" || state.mqttCmd.status === "waiting_ack";
  }

  function clearMqttCommandTimer() {
    if (state.mqttCmd.timeoutId !== null) {
      window.clearTimeout(state.mqttCmd.timeoutId);
      state.mqttCmd.timeoutId = null;
    }
  }

  function getCommandBadgeLabel(cmdStatus) {
    const keyMap = {
      idle: "monitoring.cmdBadgeIdle",
      sending: "monitoring.cmdBadgeSending",
      waiting_ack: "monitoring.cmdBadgeWaitingAck",
      accepted: "monitoring.cmdBadgeAccepted",
      rejected: "monitoring.cmdBadgeRejected",
      error: "monitoring.cmdBadgeError",
      timeout: "monitoring.cmdBadgeTimeout",
      failed: "monitoring.cmdBadgeFailed"
    };
    return tr(keyMap[cmdStatus] || "monitoring.cmdBadgeIdle");
  }

  function renderHomeSnapshot(meta) {
    if (el.homeSnapshotPill) {
      el.homeSnapshotPill.setAttribute("data-state", meta.pillState);
      el.homeSnapshotPill.textContent = meta.sourceLabel.toUpperCase();
    }
    if (el.homeSnapshotAngle) {
      el.homeSnapshotAngle.textContent = meta.angleDisplay;
    }
    const thumbNumeric = Number.parseFloat(meta.angleDisplay);
    const thumbOffset = state.mode === "mqtt" ? HW_MIN_ANGLE : MIN_KNEE_ANGLE;
    const thumbAngle = Number.isFinite(thumbNumeric)
      ? clamp(thumbNumeric - thumbOffset, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE)
      : 0;
    if (el.homeThumbTibiaRig) {
      el.homeThumbTibiaRig.setAttribute("transform", `rotate(${thumbAngle.toFixed(2)} 46 20)`);
    }
    if (el.homeThumbArc) {
      if (!Number.isFinite(thumbNumeric) || thumbAngle < 1) {
        el.homeThumbArc.setAttribute("d", "");
      } else {
        const trRad = (thumbAngle * Math.PI) / 180;
        const trR = 20;
        const ax = 46 + trR * Math.cos(trRad);
        const ay = 20 + trR * Math.sin(trRad);
        el.homeThumbArc.setAttribute(
          "d",
          `M 46 20 L ${46 + trR} 20 A ${trR} ${trR} 0 0 1 ${ax.toFixed(2)} ${ay.toFixed(2)} Z`
        );
      }
    }
    if (el.homeSnapshotSource) {
      el.homeSnapshotSource.textContent = meta.sourceLabel;
    }
    if (el.homeSnapshotConn) {
      el.homeSnapshotConn.textContent = meta.connSummary;
    }
    if (el.homeSnapshotActuator) {
      el.homeSnapshotActuator.textContent = meta.actuatorSummary;
    }
    if (el.homeSnapshotNote) {
      el.homeSnapshotNote.textContent = meta.noteText;
    }
    if (el.navMonitoringDot) {
      el.navMonitoringDot.className = `led-square nav-live-dot ${meta.navDotClass}`;
    }
  }

  function formatMovementSummary() {
    return tr("monitoring.configSummaryFmt", {
      min: state.minAngle,
      max: state.maxAngle,
      cycles: state.targetCycles
    });
  }

  function renderMovementConfigPanel() {
    const isSim = state.mode === "simulation";
    if (el.movementConfigSyncBadge) {
      el.movementConfigSyncBadge.setAttribute("data-state", isSim ? "sim" : "waiting");
      el.movementConfigSyncBadge.textContent = isSim
        ? tr("monitoring.movementSyncSimBadge")
        : tr("monitoring.movementSyncHwBadge");
    }
    if (el.movementConfigSummary) {
      el.movementConfigSummary.textContent = formatMovementSummary();
    }
    if (el.movementConfigHwNote) {
      el.movementConfigHwNote.hidden = isSim;
    }
    if (el.movementConfigError) {
      if (state.movementConfigErr) {
        el.movementConfigError.hidden = false;
        el.movementConfigError.textContent = tr(
          state.movementConfigErr.key,
          state.movementConfigErr.params
        );
      } else {
        el.movementConfigError.hidden = true;
        el.movementConfigError.textContent = "";
      }
    }
  }

  function renderDataManagementPanel() {
    const isHw = state.mode === "mqtt";
    if (el.dataManagementZone) {
      el.dataManagementZone.hidden = !isHw;
    }
    if (el.hwRecordCountBadge) {
      el.hwRecordCountBadge.textContent = tr("monitoring.recordCountFmt", {
        count: state.hwRecordedSamples.length
      });
    }
    if (el.dataMgmtStatusMsg) {
      if (state.dataMgmtMsg) {
        el.dataMgmtStatusMsg.hidden = false;
        el.dataMgmtStatusMsg.setAttribute("data-level", state.dataMgmtMsg.level || "info");
        el.dataMgmtStatusMsg.textContent = tr(state.dataMgmtMsg.key, state.dataMgmtMsg.params);
      } else {
        el.dataMgmtStatusMsg.hidden = true;
        el.dataMgmtStatusMsg.textContent = "";
      }
    }

    const hist = isHw ? state.importedHistory : null;
    if (el.importedDataBanner) {
      el.importedDataBanner.hidden = !hist;
      if (hist && el.importedBannerSub) {
        el.importedBannerSub.textContent = tr("monitoring.importedBannerSub", {
          count: hist.rows.length,
          file: hist.fileName
        });
      }
    }
    if (el.chartHistoryPill) {
      el.chartHistoryPill.hidden = !hist;
    }
    if (el.importedSummaryCard) {
      el.importedSummaryCard.hidden = !hist;
      if (hist) {
        if (el.importedFileNameVal) el.importedFileNameVal.textContent = hist.fileName;
        if (el.importedRowCountVal) el.importedRowCountVal.textContent = String(hist.rows.length);
        if (el.importedAngleRangeVal) {
          el.importedAngleRangeVal.textContent = `${hist.minAngle.toFixed(1)}° – ${hist.maxAngle.toFixed(1)}°`;
        }
        if (el.importedSpanVal) {
          el.importedSpanVal.textContent = formatDuration(hist.durationSec * 1000);
        }
      }
    }
  }

  function renderHardwareMonitoringControlBar() {
    const isHw = state.mode === "mqtt";
    if (el.hwMonitoringControlBar) {
      el.hwMonitoringControlBar.hidden = !isHw;
    }
    if (!isHw) return;

    const isLocalHttp = state.hwTransport === "local_http";
    if (el.hwTransportMqttBtn && el.hwTransportHttpBtn) {
      el.hwTransportMqttBtn.classList.toggle("is-active", !isLocalHttp);
      el.hwTransportMqttBtn.setAttribute("aria-pressed", String(!isLocalHttp));
      el.hwTransportHttpBtn.classList.toggle("is-active", isLocalHttp);
      el.hwTransportHttpBtn.setAttribute("aria-pressed", String(isLocalHttp));
      if (lastSyncedTransport !== state.hwTransport || !el.hwTransportSwitch.classList.contains("has-indicator")) {
        const activeTransportBtn = isLocalHttp ? el.hwTransportHttpBtn : el.hwTransportMqttBtn;
        syncSegmentedIndicator(el.hwTransportSwitch, el.hwTransportIndicator, activeTransportBtn, false);
        lastSyncedTransport = state.hwTransport;
      }
    }

    if (el.localHttpConfigRow) {
      el.localHttpConfigRow.hidden = !isLocalHttp;
    }
    if (el.localHttpMonitoringRow) {
      el.localHttpMonitoringRow.hidden = !isLocalHttp;
    }

    if (isLocalHttp) {
      if (el.localHttpConnectBtn) {
        const isConnecting = state.localHttpConnState === "connecting";
        el.localHttpConnectBtn.setAttribute("data-busy", String(isConnecting));
        el.localHttpConnectBtn.textContent =
          state.localHttpConnState === "online" || isConnecting
            ? tr("monitoring.localHttpDisconnectBtn")
            : tr("monitoring.localHttpConnectBtn");
      }
      const mixedBlocked = isMixedContentBlocked(state.localHttpUrl);
      if (el.localHttpMixedContentWarn) {
        el.localHttpMixedContentWarn.hidden = !mixedBlocked;
        if (mixedBlocked) {
          el.localHttpMixedContentWarn.textContent = tr("monitoring.localHttpHttpsWarn");
        }
      }
      if (el.localHttpCorsNote) {
        el.localHttpCorsNote.hidden = mixedBlocked;
      }
    }

    // Monitoring Toggle Switch reflects confirmed firmware state ONLY
    if (el.monitoringToggleBtn && el.monitoringToggleStateText) {
      const busy = isLocalHttp && state.localHttpPendingAction === "toggle";
      let switchState = "off";
      let ariaChecked = "false";
      let stateLabel = tr("monitoring.toggleStateOff");

      if (busy) {
        switchState = state.localHttpMonitoring === true ? "on" : "off";
        ariaChecked = state.localHttpMonitoring === true ? "true" : "false";
        stateLabel = tr("monitoring.toggleStateSending");
      } else if (isLocalHttp) {
        if (state.localHttpConnState === "online" && state.localHttpMonitoring === true) {
          switchState = "on";
          ariaChecked = "true";
          stateLabel = tr("monitoring.toggleStateOn");
        } else if (state.localHttpConnState === "online" && state.localHttpMonitoring === false) {
          switchState = "off";
          ariaChecked = "false";
          stateLabel = tr("monitoring.toggleStateOff");
        } else {
          switchState = "unknown";
          ariaChecked = "false";
          stateLabel = tr("monitoring.toggleStateUnknown");
        }
      } else {
        const devStat = (state.mqttDeviceStatus || "").trim().toLowerCase();
        if (state.mqttConnState === "online" && state.mqttMonitoring === true) {
          switchState = "on";
          ariaChecked = "true";
          stateLabel = tr("monitoring.toggleStateOn");
        } else if (state.mqttConnState === "online" && state.mqttMonitoring === false && devStat !== "offline") {
          switchState = "off";
          ariaChecked = "false";
          stateLabel = tr("monitoring.toggleStateOff");
        } else if (state.mqttConnState === "online" && (devStat === "running" || devStat === "active" || devStat === "on")) {
          switchState = "on";
          ariaChecked = "true";
          stateLabel = tr("monitoring.toggleStateOn");
        } else if (state.mqttConnState === "online" && devStat && devStat !== "offline") {
          switchState = "off";
          ariaChecked = "false";
          stateLabel = tr("monitoring.toggleStateOff");
        } else {
          switchState = "unknown";
          ariaChecked = "false";
          stateLabel = tr("monitoring.toggleStateUnknown");
        }
      }

      el.monitoringToggleBtn.setAttribute("data-state", switchState);
      el.monitoringToggleBtn.setAttribute("data-busy", String(busy));
      el.monitoringToggleBtn.setAttribute("aria-checked", ariaChecked);
      el.monitoringToggleBtn.disabled = !isLocalHttp || Boolean(state.localHttpPendingAction !== null);
      el.monitoringToggleStateText.textContent = stateLabel;
    }

    if (el.calibrateZeroBtn) {
      const calBusy = isLocalHttp && state.localHttpPendingAction === "calibrate";
      if (!isLocalHttp) {
        disarmConfirmButton(el.calibrateZeroBtn, "monitoring.calibrateZeroBtn");
      }
      const isArmed = isLocalHttp && !calBusy && el.calibrateZeroBtn.getAttribute("data-confirm") === "true";
      el.calibrateZeroBtn.setAttribute("data-busy", String(calBusy));
      el.calibrateZeroBtn.disabled = !isLocalHttp || Boolean(state.localHttpPendingAction !== null);
      if (calBusy) {
        el.calibrateZeroBtn.textContent = tr("monitoring.calibrateZeroSending");
      } else if (!isArmed) {
        el.calibrateZeroBtn.textContent = tr("monitoring.calibrateZeroBtn");
      } else {
        el.calibrateZeroBtn.textContent = tr("monitoring.calibrateConfirmBtn");
      }
    }

    if (el.monitoringControlAlert) {
      if (state.localHttpAlert) {
        el.monitoringControlAlert.hidden = false;
        el.monitoringControlAlert.setAttribute("data-level", state.localHttpAlert.level || "info");
        el.monitoringControlAlert.textContent = tr(
          state.localHttpAlert.key,
          state.localHttpAlert.params
        );
      } else if (!isLocalHttp && state.mqttReasonKey === "monitoring.reasonMissingPassword") {
        el.monitoringControlAlert.hidden = false;
        el.monitoringControlAlert.setAttribute("data-level", "warn");
        el.monitoringControlAlert.textContent = tr(state.mqttReasonKey, state.mqttReasonParams);
      } else {
        el.monitoringControlAlert.hidden = true;
        el.monitoringControlAlert.textContent = "";
      }
    }
  }

  function renderModeControls() {
    const isSim = state.mode === "simulation";
    const isTech = state.audience === "technical";
    const isMqttTransport = !isSim && state.hwTransport === "mqtt";
    const isLocalHttpTransport = !isSim && state.hwTransport === "local_http";
    const isPublicEmqx = isMqttTransport && !isTech;
    const lockParameters = isMqttTransport && isMqttCommandPending();

    el.modeSimBtn.classList.toggle("is-active", isSim);
    el.modeSimBtn.setAttribute("aria-pressed", String(isSim));
    el.modeMqttBtn.classList.toggle("is-active", !isSim);
    el.modeMqttBtn.setAttribute("aria-pressed", String(!isSim));

    el.simControlsRow.hidden = !isSim && !(isTech && (isMqttTransport || isLocalHttpTransport));
    if (el.simSpeedGroup) {
      el.simSpeedGroup.hidden = !isSim;
    }
    if (el.hwTargetGroup) {
      el.hwTargetGroup.hidden = !(!isSim && isTech);
    }
    if (el.movementConfigDisclosure) {
      el.movementConfigDisclosure.hidden = !isSim;
    }
    if (el.hwRawAngleMetaCell) {
      el.hwRawAngleMetaCell.hidden = isSim || !isTech;
    }

    const subMode =
      state.hwSubMode === "manual"
        ? "manual"
        : state.hwSubMode === "soft_flex"
          ? "soft_flex"
          : "cpm";
    if (el.hwModeCpmBtn && el.hwModeManualBtn && el.hwModeSoftFlexBtn) {
      el.hwModeCpmBtn.classList.toggle("is-active", subMode === "cpm");
      el.hwModeCpmBtn.setAttribute("aria-pressed", String(subMode === "cpm"));
      el.hwModeCpmBtn.disabled = lockParameters;
      el.hwModeManualBtn.classList.toggle("is-active", subMode === "manual");
      el.hwModeManualBtn.setAttribute("aria-pressed", String(subMode === "manual"));
      el.hwModeManualBtn.disabled = lockParameters;
      el.hwModeSoftFlexBtn.classList.toggle("is-active", subMode === "soft_flex");
      el.hwModeSoftFlexBtn.setAttribute("aria-pressed", String(subMode === "soft_flex"));
      el.hwModeSoftFlexBtn.disabled = lockParameters;
    }
    if (el.hwCpmFieldsPanel) {
      el.hwCpmFieldsPanel.hidden = subMode !== "cpm";
    }
    if (el.hwManualFieldsPanel) {
      el.hwManualFieldsPanel.hidden = subMode !== "manual";
    }
    if (el.hwSoftFlexFieldsPanel) {
      el.hwSoftFlexFieldsPanel.hidden = subMode !== "soft_flex";
    }

    if (el.softFlexDirDescBtn && el.softFlexDirAscBtn) {
      const isAsc = state.hwSoftDir === "asc";
      el.softFlexDirDescBtn.classList.toggle("is-active", !isAsc);
      el.softFlexDirDescBtn.setAttribute("aria-pressed", String(!isAsc));
      el.softFlexDirDescBtn.disabled = lockParameters;
      el.softFlexDirAscBtn.classList.toggle("is-active", isAsc);
      el.softFlexDirAscBtn.setAttribute("aria-pressed", String(isAsc));
      el.softFlexDirAscBtn.disabled = lockParameters;
    }
    [el.hwSoftStartInput, el.hwSoftEndInput, el.hwSoftStepInput, el.hwSoftPauseInput].forEach((inp) => {
      if (inp) inp.disabled = lockParameters;
    });
    if (el.hwSoftStartClin && el.hwSoftStartInput) {
      const sVal = parseStrictIntInRange(el.hwSoftStartInput.value, HW_MIN_ANGLE, HW_MAX_ANGLE);
      el.hwSoftStartClin.textContent = sVal !== null ? tr("monitoring.clinicalBadgeFmt", { deg: hwToClinical(sVal) }) : "--";
    }
    if (el.hwSoftEndClin && el.hwSoftEndInput) {
      const eVal = parseStrictIntInRange(el.hwSoftEndInput.value, HW_MIN_ANGLE, HW_MAX_ANGLE);
      el.hwSoftEndClin.textContent = eVal !== null ? tr("monitoring.clinicalBadgeFmt", { deg: hwToClinical(eVal) }) : "--";
    }
    if (el.hwSoftSequencePreview) {
      const softPreview = validateHwSoftFlexInputs();
      if (softPreview.ok) {
        const previewStr =
          softPreview.sequence.length <= 5
            ? softPreview.sequence.map((d) => `${d}°`).join(" → ")
            : `${softPreview.sequence[0]}° → ${softPreview.sequence[1]}° → ... → ${softPreview.sequence[softPreview.sequence.length - 1]}°`;
        el.hwSoftSequencePreview.textContent = tr("monitoring.softFlexPreviewFmt", {
          start: softPreview.startAngle,
          end: softPreview.endAngle,
          steps: softPreview.totalSteps,
          pause: softPreview.pauseSec
        }) + ` (${previewStr})`;
      } else {
        el.hwSoftSequencePreview.textContent = tr(softPreview.key, softPreview.params || {});
      }
    }

    if (el.hwCpmMinEquiv && el.hwCpmMinInput) {
      const m = parseStrictIntInRange(el.hwCpmMinInput.value, 0, 89);
      el.hwCpmMinEquiv.textContent = m !== null ? tr("monitoring.hwEquivFmt", { hw: clinicalToHw(m) }) : "--";
    }
    if (el.hwCpmMaxEquiv && el.hwCpmMaxInput) {
      const mx = parseStrictIntInRange(el.hwCpmMaxInput.value, 1, 90);
      el.hwCpmMaxEquiv.textContent = mx !== null ? tr("monitoring.hwEquivFmt", { hw: clinicalToHw(mx) }) : "--";
    }
    [
      el.hwCpmMinInput,
      el.hwCpmMaxInput,
      el.hwCpmCyclesInput,
      el.hwCpmDurationMinInput,
      el.hwCpmFlexPauseInput,
      el.hwCpmExtPauseInput
    ].forEach((inp) => {
      if (inp) inp.disabled = lockParameters;
    });

    if (el.hwSpeedSlider) {
      const speedVal = clamp(state.hwSpeedPct, HW_SPEED_MIN_PCT, HW_SPEED_MAX_PCT);
      if (Number(el.hwSpeedSlider.value) !== speedVal) {
        el.hwSpeedSlider.value = String(speedVal);
      }
      const spPct = ((speedVal - HW_SPEED_MIN_PCT) / (HW_SPEED_MAX_PCT - HW_SPEED_MIN_PCT)) * 100;
      el.hwSpeedSlider.style.setProperty("--slider-fill", `${spPct}%`);
      el.hwSpeedSlider.disabled = lockParameters;
      if (el.hwSpeedReadout) el.hwSpeedReadout.textContent = `${speedVal}%`;
    }

    if (el.hwTargetSlider && Number(el.hwTargetSlider.value) !== state.hwTargetAngle) {
      el.hwTargetSlider.value = String(state.hwTargetAngle);
    }
    if (el.hwTargetSlider) {
      const hwPct = ((clamp(state.hwTargetAngle, HW_MIN_ANGLE, HW_MAX_ANGLE) - HW_MIN_ANGLE) / (HW_MAX_ANGLE - HW_MIN_ANGLE)) * 100;
      el.hwTargetSlider.style.setProperty("--slider-fill", `${hwPct}%`);
      el.hwTargetSlider.disabled = lockParameters;
    }
    if (el.hwTargetInput) {
      if (document.activeElement !== el.hwTargetInput) {
        el.hwTargetInput.value = state.hwTargetInputVal;
      }
      el.hwTargetInput.classList.toggle("is-invalid", Boolean(state.hwTargetErr));
      el.hwTargetInput.disabled = lockParameters;
    }
    if (el.hwTargetClinicalBadge) {
      el.hwTargetClinicalBadge.textContent = tr("monitoring.clinicalBadgeFmt", {
        deg: hwToClinical(state.hwTargetAngle)
      });
    }
    if (el.hwTargetReadout) {
      el.hwTargetReadout.textContent = `${state.hwTargetAngle}°`;
    }
    if (el.hwTargetError) {
      el.hwTargetError.hidden = !state.hwTargetErr;
      if (!state.hwTargetErr) {
        el.hwTargetError.textContent = "";
      } else if (typeof state.hwTargetErr === "string") {
        el.hwTargetError.textContent = tr(state.hwTargetErr);
      } else {
        el.hwTargetError.textContent = tr(state.hwTargetErr.key, state.hwTargetErr.params || {});
      }
    }
    if (el.actuatorControlsBar) {
      const showHwCtrls = !isSim && isTech;
      el.actuatorControlsBar.hidden = !isSim && !isTech;
      el.actuatorControlsBar.classList.toggle("has-reset-pos", showHwCtrls);
    }
    if (el.resetPositionBtn) {
      el.resetPositionBtn.hidden = isSim || !isTech;
    }
    if (el.resetBtnLabel) {
      el.resetBtnLabel.textContent = isSim ? tr("monitoring.resetLabel") : tr("monitoring.clearChartLabel");
    }
    if (el.publicMqttReadOnlyNote) {
      el.publicMqttReadOnlyNote.hidden = !isPublicEmqx;
    }
    if (el.targetAngleSliderLabel) {
      el.targetAngleSliderLabel.textContent = isSim
        ? tr("monitoring.sliderLabel")
        : tr("monitoring.sliderLabelMqtt");
    }
    if (el.resetBtn) {
      const resetTip = isSim ? tr("monitoring.resetTitle") : tr("monitoring.resetLocalTitle");
      el.resetBtn.setAttribute("title", resetTip);
      el.resetBtn.setAttribute("aria-label", resetTip);
    }

    el.targetAngleSlider.disabled = lockParameters;
    el.mqttCommandPanel.hidden = !(isMqttTransport && isTech);
    if (el.operatorAccessNote) {
      el.operatorAccessNote.hidden = !(isMqttTransport && isTech);
    }
    el.mqttTopicsRow.hidden = !isMqttTransport;
    el.mqttCmdTopicRow.hidden = !isMqttTransport;
    el.mqttCmdStatusRow.hidden = !isMqttTransport;
    el.lastTelemetryRow.hidden = isSim;
    el.mqttReconnectBtn.hidden = !(
      (isMqttTransport && state.mqttConnState === "offline") ||
      (isLocalHttpTransport && state.localHttpConnState === "offline")
    );

    if (el.targetAngleReadout) {
      el.targetAngleReadout.textContent = `${state.maxAngle}°`;
    }
    if (el.targetAngleSlider && Number(el.targetAngleSlider.value) !== state.maxAngle) {
      el.targetAngleSlider.value = String(state.maxAngle);
    }
    if (el.targetAngleSlider && lastSliderFillAngle !== state.maxAngle) {
      const sliderPct = (clamp(state.maxAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE) / MAX_SCALE_ANGLE) * 100;
      el.targetAngleSlider.style.setProperty("--slider-fill", `${sliderPct}%`);
      lastSliderFillAngle = state.maxAngle;
    }

    el.speedButtons.forEach((btn) => {
      const btnSpeed = Number(btn.getAttribute("data-speed"));
      const selected = btnSpeed === state.cycleDurationSec;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
      btn.disabled = lockParameters;
    });

    renderHardwareMonitoringControlBar();
    renderMovementConfigPanel();
    renderDataManagementPanel();

    if (lastSyncedMode !== state.mode) {
      const activeModeBtn = isSim ? el.modeSimBtn : el.modeMqttBtn;
      syncSegmentedIndicator(el.modeSwitch, el.modeIndicator, activeModeBtn, false);
      lastSyncedMode = state.mode;
    }

    if (lastSyncedSpeed !== state.cycleDurationSec) {
      const selectedSpeedBtn = Array.from(el.speedButtons || []).find(
        (btn) => Number(btn.getAttribute("data-speed")) === state.cycleDurationSec
      );
      syncSegmentedIndicator(el.speedSelector, el.speedIndicator, selectedSpeedBtn, false);
      lastSyncedSpeed = state.cycleDurationSec;
    }

    if (lastSyncedLang !== state.lang) {
      const activeLangBtn = state.lang === "en" ? el.langEnBtn : el.langIdBtn;
      syncSegmentedIndicator(el.langSwitch, el.langIndicator, activeLangBtn, false);
      lastSyncedLang = state.lang;
    }

    if (lastSyncedAudience !== state.audience) {
      const activeAudienceBtn = isTech ? el.audienceTechBtn : el.audiencePublicBtn;
      syncSegmentedIndicator(el.audienceSwitch, el.audienceIndicator, activeAudienceBtn, false);
      lastSyncedAudience = state.audience;
    }

    if (el.hwTargetGroup && !el.hwTargetGroup.hidden && el.hwModeSwitch) {
      const hwModeInd = el.hwModeSwitch.querySelector(".seg-indicator");
      const activeSubBtn =
        subMode === "manual"
          ? el.hwModeManualBtn
          : subMode === "soft_flex"
            ? el.hwModeSoftFlexBtn
            : el.hwModeCpmBtn;
      syncSegmentedIndicator(el.hwModeSwitch, hwModeInd, activeSubBtn, false);
    }
    if (el.hwSoftFlexFieldsPanel && !el.hwSoftFlexFieldsPanel.hidden && el.softFlexDirSwitch) {
      const softDirInd = el.softFlexDirSwitch.querySelector(".seg-indicator");
      const activeDirBtn = state.hwSoftDir === "asc" ? el.softFlexDirAscBtn : el.softFlexDirDescBtn;
      syncSegmentedIndicator(el.softFlexDirSwitch, softDirInd, activeDirBtn, false);
    }
  }

  function formatTherapyDirectionLabel(dirRaw) {
    const d = String(dirRaw || "NONE").trim().toUpperCase();
    if (d === "FLEXION") return tr("monitoring.phaseFlexion");
    if (d === "EXTENSION") return tr("monitoring.phaseExtension");
    if (d === "PAUSE_FLEXION") return tr("monitoring.phaseDwellFlexion");
    if (d === "PAUSE_EXTENSION") return tr("monitoring.phaseDwellExtension");
    if (d === "PAUSE_STEP") return tr("monitoring.phaseDwellStep");
    if (d === "RESET_90") return tr("monitoring.phaseResetHome");
    if (d === "PAUSED") return tr("monitoring.phasePaused");
    return d || "IDLE";
  }

  function updateTherapyStatusAndPauseChrome(statusUpper, phaseLabel, completed, target, remainingSec, romText, speedText, disableAll) {
    const s = String(statusUpper || "IDLE").toUpperCase();
    if (el.therapyStatusBadge) {
      el.therapyStatusBadge.setAttribute("data-state", getTherapyStatusTagState(s));
      el.therapyStatusBadge.textContent = s;
    }

    if (el.pauseResumeBtn && el.pauseResumeLabel) {
      const isPausedState = s === "PAUSED";
      const isRunningState = s === "RUNNING";
      el.pauseResumeBtn.setAttribute("data-pause-state", isPausedState ? "paused" : "running");
      el.pauseResumeLabel.textContent = tr(isPausedState ? "monitoring.resumeLabel" : "monitoring.pauseLabel");
      el.pauseResumeBtn.disabled = Boolean(disableAll) || (!isRunningState && !isPausedState);
    }

    const safeTarget = Number(target) > 0 ? Number(target) : 0;
    const safeDone = Math.max(0, Number(completed) || 0);
    const pct = safeTarget > 0 ? clamp(Math.round((safeDone / safeTarget) * 100), 0, 100) : 0;
    if (el.cycleProgressFill) {
      el.cycleProgressFill.style.width = `${pct}%`;
    }

    if (el.remainingDurationText) {
      if (Number(remainingSec) > 0 && (s === "RUNNING" || s === "PAUSED")) {
        el.remainingDurationText.hidden = false;
        el.remainingDurationText.textContent = tr("monitoring.remainingTimeFmt", {
          time: formatDurationShort(remainingSec)
        });
      } else {
        el.remainingDurationText.hidden = true;
      }
    }

    if (el.activePhaseDisplay) el.activePhaseDisplay.textContent = phaseLabel || s;
    if (el.activeRomSummary && romText) el.activeRomSummary.textContent = romText;
    if (el.activeSpeedSummary && speedText) el.activeSpeedSummary.textContent = speedText;
  }

  function syncHwSessionHistoryTransition(nextStatusRaw, opts) {
    const nextStatus = String(nextStatusRaw || "IDLE").toUpperCase();
    const prev = state.prevHwTherapyStatus || "IDLE";
    state.prevHwTherapyStatus = nextStatus;

    if (nextStatus === "RUNNING" && prev !== "RUNNING" && prev !== "PAUSED") {
      state.hwActiveSessionStartMs = Date.now();
    }

    const wasActive = prev === "RUNNING" || prev === "PAUSED";
    const isTerminal = nextStatus === "COMPLETED" || nextStatus === "STOPPED" || nextStatus === "FAULT";
    if (!wasActive || !isTerminal) return;

    const minHw = opts.minAngle !== null && opts.minAngle !== undefined ? opts.minAngle : HW_MIN_ANGLE;
    const maxHw = opts.maxAngle !== null && opts.maxAngle !== undefined ? opts.maxAngle : HW_MAX_ANGLE;
    const minClin = Math.round(hwToClinical(minHw));
    const maxClin = Math.round(hwToClinical(maxHw));
    let romText = `${minClin}°–${maxClin}°`;
    let tgtCycles = Math.max(0, Number(opts.targetCycles) || 0);
    let doneCycles = Math.max(0, Number(opts.completedCycles) || 0);
    if (opts.therapyMode === "manual") {
      romText = tr("monitoring.clinicalBadgeFmt", { deg: Math.round(hwToClinical(opts.targetAngle || HW_DEFAULT_TARGET_ANGLE)) });
      tgtCycles = 1;
    } else if (opts.therapyMode === "soft_flex") {
      const sA = opts.softStartAngle !== null && opts.softStartAngle !== undefined ? opts.softStartAngle : HW_MAX_ANGLE;
      const eA = opts.softEndAngle !== null && opts.softEndAngle !== undefined ? opts.softEndAngle : HW_MIN_ANGLE;
      romText = `${sA}°→${eA}° HW`;
      tgtCycles = Math.max(0, Number(opts.totalSteps) || 0);
      doneCycles = Math.max(0, Number(opts.completedSteps) || 0);
    }
    const fallbackSec = state.hwActiveSessionStartMs > 0 ? Math.floor((Date.now() - state.hwActiveSessionStartMs) / 1000) : 0;
    const elapsedSec = opts.elapsedSec !== null && opts.elapsedSec !== undefined && opts.elapsedSec > 0 ? opts.elapsedSec : fallbackSec;

    recordTherapySessionHistory({
      sourceKey: opts.sourceKey,
      romText,
      cyclesText: `${doneCycles}/${tgtCycles}`,
      durationSec: elapsedSec,
      status: nextStatus,
      speedText: `${opts.speedPct || HW_SPEED_DEFAULT_PCT}%`
    });
  }

  function renderSimulationUI() {
    const isTech = state.audience === "technical";
    const displayAngle = state.currentAngle.toFixed(1);
    const simDataLabel = tr("common.simData");
    const lastUpdatedStr = state.simLastUpdatedAt
      ? formatClock(state.simLastUpdatedAt)
      : tr("common.noData");

    el.angleValue.textContent = displayAngle;
    el.cycleCount.textContent = `${state.cycles} / ${state.targetCycles}`;
    el.durationDisplay.textContent = formatDuration(state.activeElapsedMs);
    el.targetRangeLabel.textContent = tr("monitoring.targetRangeFmt", {
      min: state.minAngle,
      max: state.maxAngle
    });

    if (el.monitoringSourcePill) {
      el.monitoringSourcePill.setAttribute("data-state", "sim");
      el.monitoringSourcePill.textContent = simDataLabel.toUpperCase();
    }
    if (el.primaryDataSourceVal) el.primaryDataSourceVal.textContent = simDataLabel;
    if (el.primaryLastUpdatedVal) el.primaryLastUpdatedVal.textContent = lastUpdatedStr;
    if (el.primaryCalibrationVal) el.primaryCalibrationVal.textContent = tr("common.virtualSimulation");
    if (el.registerDataSourceDetail) el.registerDataSourceDetail.textContent = simDataLabel;
    if (el.publicDeviceConnDetail) el.publicDeviceConnDetail.textContent = tr("monitoring.publicConnSim");

    const simTherapyStatus = state.isRunning
      ? "RUNNING"
      : state.simPhase === "paused"
        ? "PAUSED"
        : state.simPhase === "completed"
          ? "COMPLETED"
          : state.simPhase === "stopped"
            ? "STOPPED"
            : "IDLE";
    const remainingSimSec =
      state.simDurationMin > 0
        ? Math.max(0, Math.ceil((state.simDurationMin * 60000 - state.activeElapsedMs) / 1000))
        : 0;

    const progressPct = Math.round(state.cycleProgress * 100);
    el.cycleProgressText.textContent =
      simTherapyStatus === "COMPLETED"
        ? tr("monitoring.simTargetReachedNote", { target: state.targetCycles })
        : tr("monitoring.simProgressCycleFmt", {
            cycles: state.cycles,
            target: state.targetCycles,
            pct: progressPct
          });

    el.startBtn.disabled = state.isRunning || simTherapyStatus === "PAUSED";
    el.stopBtn.disabled = !state.isRunning && simTherapyStatus !== "PAUSED";
    el.resetBtn.disabled = false;

    const phase = getSimMotionDirection();
    el.motionPhaseBadge.setAttribute("data-state", phase === "dwell_flexion" ? "flexion" : phase === "dwell_extension" ? "extension" : phase);

    let phaseReadable = tr("monitoring.phaseIdle");
    if (phase === "flexion") {
      phaseReadable = tr("monitoring.phaseFlexion");
      el.angleDescription.textContent = tr("monitoring.descSimFlexion", { target: state.maxAngle });
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusFlexion");
    } else if (phase === "dwell_flexion") {
      phaseReadable = tr("monitoring.phaseDwellFlexion");
      el.angleDescription.textContent = tr("monitoring.descSimFlexion", { target: state.maxAngle });
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusFlexion");
    } else if (phase === "extension") {
      phaseReadable = tr("monitoring.phaseExtension");
      el.angleDescription.textContent = tr("monitoring.descSimExtension");
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusExtension");
    } else if (phase === "dwell_extension") {
      phaseReadable = tr("monitoring.phaseDwellExtension");
      el.angleDescription.textContent = tr("monitoring.descSimExtension");
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusExtension");
    } else if (phase === "paused") {
      phaseReadable = tr("monitoring.phasePaused");
      el.angleDescription.textContent = tr("monitoring.descSimPaused", { angle: displayAngle });
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusPaused");
    } else {
      phaseReadable = simTherapyStatus === "COMPLETED" ? tr("monitoring.phaseCompleted") : tr("monitoring.phaseIdle");
      el.angleDescription.textContent = tr("monitoring.descSimIdle");
      el.deviceStatusDetail.textContent = tr("monitoring.simStatusIdle");
    }
    el.motionPhaseBadge.textContent = phaseReadable;

    updateTherapyStatusAndPauseChrome(
      simTherapyStatus,
      phaseReadable,
      state.cycles,
      state.targetCycles,
      remainingSimSec,
      `ROM: ${state.minAngle}°–${state.maxAngle}°`,
      tr("monitoring.activeSimSpeedFmt", { speed: state.cycleDurationSec }),
      false
    );

    if (el.monitoringStatusDetail) {
      el.monitoringStatusDetail.textContent = state.isRunning
        ? tr("monitoring.monStatusSimActive")
        : state.hasStartedOnce
          ? tr("monitoring.monStatusSimPaused")
          : tr("monitoring.monStatusSimIdle");
    }
    if (el.magnetStatusBadge) {
      el.magnetStatusBadge.setAttribute("data-state", "sim");
      el.magnetStatusBadge.textContent = tr("monitoring.magnetSimVal");
    }
    if (el.headerMonitoringBadge && el.headerMonitoringDot && el.headerMonitoringText) {
      el.headerMonitoringBadge.setAttribute("data-state", state.isRunning ? "active" : "idle");
      el.headerMonitoringDot.className = state.isRunning
        ? "led-square led-teal"
        : state.hasStartedOnce
          ? "led-square led-amber"
          : "led-square led-muted";
      el.headerMonitoringText.textContent = cleanStatusCardValue(tr("monitoring.hdrMonSim"));
    }

    el.modeOperationDetail.textContent = tr("monitoring.modeOpSim");
    el.brokerDeviceLabel.textContent = tr("monitoring.regEspLabel");
    if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiLocalSim");
    if (el.mqttConnRegisterDetail) el.mqttConnRegisterDetail.textContent = tr("monitoring.mqttConnInactiveSim");
    if (el.actuatorStatusBadge) {
      el.actuatorStatusBadge.setAttribute("data-state", "sim");
      el.actuatorStatusBadge.textContent = tr("monitoring.actuatorBadgeSim");
    }
    if (el.actuatorStatusNote) {
      el.actuatorStatusNote.textContent = tr("monitoring.actuatorNoteSim");
    }

    el.rateOrProtocolLabel.textContent = tr("monitoring.regRateOrProtocolSim");
    el.rateOrProtocolDetail.textContent = tr("monitoring.regRateSimVal");
    el.chartSubtitle.textContent = isTech
      ? tr("monitoring.chartSubtitleSimTech")
      : tr("monitoring.chartSubtitleSimPublic");
    setChartEmptyHintHtml(tr("monitoring.chartEmptySim"));

    let hdrConnText = "";
    let navDotClass = "led-amber";

    if (state.isRunning) {
      el.durationStatusText.textContent = tr("monitoring.simDurRunning");
      hdrConnText = tr("monitoring.hdrConnSimActive");
      navDotClass = "led-teal";

      el.headerConnBadge.setAttribute("data-state", "active");
      el.headerConnDot.className = "led-square led-teal";
      el.headerConnText.textContent = cleanStatusCardValue(hdrConnText);

      el.headerSensorBadge.setAttribute("data-state", "active");
      el.headerSensorDot.className = "led-square led-blue";
      el.headerSensorText.textContent = cleanStatusCardValue(
        tr("monitoring.hdrSensorSimActive", { angle: displayAngle })
      );

      el.as5600StatusBadge.setAttribute("data-state", "active");
      el.as5600StatusBadge.textContent = tr("monitoring.badgeAs5600SimActive");
      el.as5600ReadingInfo.textContent = tr("monitoring.infoAs5600SimActive", { angle: displayAngle });

      el.connCardPill.setAttribute("data-state", "active");
      el.connCardPill.textContent = tr("monitoring.pillActive");
      el.espStatusDetail.textContent = tr("monitoring.espSimNotConnected");
      el.sessionStateDetail.textContent = tr("monitoring.sessionSimRunning");
    } else if (state.hasStartedOnce) {
      el.durationStatusText.textContent = tr("monitoring.simDurPaused");
      hdrConnText = tr("monitoring.hdrConnSimPaused");

      el.headerConnBadge.setAttribute("data-state", "connecting");
      el.headerConnDot.className = "led-square led-amber";
      el.headerConnText.textContent = cleanStatusCardValue(hdrConnText);

      el.headerSensorBadge.setAttribute("data-state", "idle");
      el.headerSensorDot.className = "led-square led-amber";
      el.headerSensorText.textContent = cleanStatusCardValue(tr("monitoring.hdrSensorSimPaused"));

      el.as5600StatusBadge.setAttribute("data-state", "paused");
      el.as5600StatusBadge.textContent = tr("monitoring.badgeAs5600SimPaused");
      el.as5600ReadingInfo.textContent = tr("monitoring.infoAs5600SimPaused", { angle: displayAngle });

      el.connCardPill.setAttribute("data-state", "sim");
      el.connCardPill.textContent = tr("monitoring.pillPaused");
      el.espStatusDetail.textContent = tr("monitoring.espSimNotConnected");
      el.sessionStateDetail.textContent = tr("monitoring.sessionSimPaused");
    } else {
      el.durationStatusText.textContent = tr("monitoring.simDurIdle");
      hdrConnText = tr("monitoring.hdrConnSimIdle");
      navDotClass = "led-muted";

      el.headerConnBadge.setAttribute("data-state", "idle");
      el.headerConnDot.className = "led-square led-muted";
      el.headerConnText.textContent = cleanStatusCardValue(hdrConnText);

      el.headerSensorBadge.setAttribute("data-state", "ready");
      el.headerSensorDot.className = "led-square led-teal";
      el.headerSensorText.textContent = cleanStatusCardValue(
        isTech
          ? tr("monitoring.hdrSensorSimReadyTech")
          : tr("monitoring.hdrSensorSimReadyPublic")
      );

      el.as5600StatusBadge.setAttribute("data-state", "ready");
      el.as5600StatusBadge.textContent = tr("monitoring.badgeAs5600SimReady");
      el.as5600ReadingInfo.textContent = tr("monitoring.infoAs5600SimReady");

      el.connCardPill.setAttribute("data-state", "sim");
      el.connCardPill.textContent = tr("monitoring.pillSim");
      el.espStatusDetail.textContent = tr("monitoring.espSimNotConnected");
      el.sessionStateDetail.textContent = tr("monitoring.sessionSimIdle");
    }

    el.modeMqttDot.className = "led-square led-muted";
    el.chartEmptyHint.hidden = state.samples.length > 0;
    if (el.kneeSvg) {
      el.kneeSvg.setAttribute("data-fault", "false");
    }
    cancelVisualAngleTween();
    visualAnim.currentAngle = state.currentAngle;
    visualAnim.targetAngle = state.currentAngle;
    updateKneeDiagram(state.currentAngle);
    syncVelocityAndMotionChrome(state.isRunning ? simVelocityDegSec : 0, state.isRunning);

    renderHomeSnapshot({
      pillState: "sim",
      sourceLabel: simDataLabel,
      angleDisplay: displayAngle,
      connSummary: hdrConnText,
      actuatorSummary: state.isRunning
        ? tr("monitoring.actuatorBadgeSim")
        : tr("home.snapshotActuatorVal"),
      noteText: isTech ? tr("home.snapshotNoteSimTech") : tr("home.snapshotNoteSimPublic"),
      navDotClass
    });
  }

  function renderLocalHttpHardwareUI() {
    const isTech = state.audience === "technical";
    const connState = state.localHttpConnState; // "offline" | "connecting" | "online"
    const connBadgeText =
      connState === "online"
        ? tr("monitoring.connOnline")
        : connState === "connecting"
          ? tr("monitoring.connConnecting")
          : tr("monitoring.connOffline");

    const isOnline = connState === "online";
    const monOn = isOnline && state.localHttpMonitoring === true;
    const sensorOk = isOnline && state.localHttpSensor === true;
    const angleValidFlag = isOnline && state.localHttpAngleValid !== false;
    const magnetCondition = isOnline
      ? classifyAs5600Condition({
          sensorOk,
          magnetOk: state.localHttpMagnet === true,
          weakFlag: state.localHttpMagnetWeak,
          strongFlag: state.localHttpMagnetStrong,
          angleValidFlag,
          magnetStatus: state.localHttpMagnetStatus
        })
      : "offline";
    const magnetOk = isOnline && (magnetCondition === "ok" || magnetCondition === "too_weak");
    const isHardMagnetFault = isOnline && magnetCondition !== "ok" && magnetCondition !== "too_weak";
    const hasAngle = isOnline && monOn && magnetOk && angleValidFlag && state.localHttpAngle !== null;

    let sourceLabel = tr("common.noData");
    let pillState = connState;
    if (isHardMagnetFault) {
      sourceLabel = tr("common.sensorDisconnected");
      pillState = "error";
    } else if (hasAngle) {
      sourceLabel = isTech
        ? tr("common.physicalSensorHttp")
        : tr("common.physicalSensorPublic");
      pillState = "online";
    } else if (isOnline || connState === "connecting") {
      sourceLabel = tr("common.awaitingData");
      pillState = "waiting";
    }

    const lastTimeStr = state.localHttpLastAt
      ? formatClock(state.localHttpLastAt)
      : isOnline
        ? tr("common.awaitingData")
        : tr("common.noData");

    if (el.monitoringSourcePill) {
      el.monitoringSourcePill.setAttribute("data-state", pillState);
      el.monitoringSourcePill.textContent = sourceLabel.toUpperCase();
    }
    if (el.primaryDataSourceVal) el.primaryDataSourceVal.textContent = sourceLabel;
    if (el.primaryLastUpdatedVal) el.primaryLastUpdatedVal.textContent = lastTimeStr;
    if (el.primaryCalibrationVal) {
      el.primaryCalibrationVal.textContent = isOnline
        ? formatCalibrationStatusLabel(state.localHttpCalibrated)
        : tr("common.calibrationPending");
    }
    if (el.registerDataSourceDetail) el.registerDataSourceDetail.textContent = sourceLabel;

    let angleDisplay = "--";
    if (hasAngle) {
      const clinicalAngle = hwToClinical(state.localHttpAngle);
      angleDisplay = clinicalAngle.toFixed(1);
      const outOfRange = state.localHttpAngle < HW_MIN_ANGLE || state.localHttpAngle > HW_MAX_ANGLE;
      setVisualAngleTarget(clinicalAngle);
      if (el.primaryHwAngleVal) {
        el.primaryHwAngleVal.textContent = `${state.localHttpAngle.toFixed(1)}° HW`;
      }
      syncVelocityAndMotionChrome(
        state.localHttpMotorActive ? null : telemetryVel.degPerSec,
        state.localHttpMotorActive === true || (telemetryVel.degPerSec !== null && Math.abs(telemetryVel.degPerSec) >= 0.4)
      );
      let descText =
        tr("monitoring.descHttpStreaming") +
        (outOfRange ? tr("monitoring.descAngleOutOfRangeNote", { angle: `${angleDisplay}° (${state.localHttpAngle.toFixed(1)}° HW)` }) : "");
      if (magnetCondition === "too_weak") {
        descText += tr("monitoring.descHttpMagnetWeakWarn");
      }
      if (state.localHttpCalibrated === false) {
        descText += tr("monitoring.descUncalibratedNote");
      }
      el.angleDescription.textContent = descText;
    } else {
      cancelVisualAngleTween();
      visualAnim.currentAngle = MIN_KNEE_ANGLE;
      visualAnim.targetAngle = MIN_KNEE_ANGLE;
      if (el.primaryHwAngleVal) {
        el.primaryHwAngleVal.textContent = "--° HW";
      }
      syncVelocityAndMotionChrome(null, false);
      el.angleValue.textContent = "--";
      updateKneeDiagram(MIN_KNEE_ANGLE, { hasData: false });
      if (isOnline && magnetCondition === "i2c_error") {
        el.angleDescription.textContent = tr("monitoring.descHttpSensorErr");
      } else if (isOnline && magnetCondition === "too_weak") {
        el.angleDescription.textContent = tr("monitoring.descHttpMagnetWeak");
      } else if (isOnline && magnetCondition === "too_strong") {
        el.angleDescription.textContent = tr("monitoring.descHttpMagnetStrong");
      } else if (isOnline && magnetCondition === "missing") {
        el.angleDescription.textContent = tr("monitoring.descHttpNoMagnet");
      } else if (isOnline && magnetCondition === "invalid") {
        el.angleDescription.textContent = tr("monitoring.descHttpInvalidAngle");
      } else if (isOnline && !monOn) {
        let offMsg = tr("monitoring.descHttpMonOff");
        if (state.localHttpCalibrated === false) {
          offMsg += tr("monitoring.descUncalibratedNote");
        }
        el.angleDescription.textContent = offMsg;
      } else {
        el.angleDescription.textContent = tr("monitoring.descHttpOffline");
      }
    }

    const localTherapyStatus = isOnline
      ? (state.localHttpTherapyStatus || (state.localHttpMotorActive ? "RUNNING" : monOn ? "READY" : "IDLE"))
      : "IDLE";
    const isSoftLocal = state.localHttpTherapyMode === "soft_flex";
    const localDone = isSoftLocal
      ? (state.localHttpCompletedSteps !== null ? state.localHttpCompletedSteps : 0)
      : (state.localHttpCompletedCycles !== null ? state.localHttpCompletedCycles : 0);
    const localTgt = isSoftLocal
      ? (state.localHttpTotalSteps !== null ? state.localHttpTotalSteps : 0)
      : (state.localHttpTargetCycles !== null ? state.localHttpTargetCycles : 0);
    const localMinClin = state.localHttpMinAngle !== null ? Math.round(hwToClinical(state.localHttpMinAngle)) : state.hwCpmMinDeg;
    const localMaxClin = state.localHttpMaxAngle !== null ? Math.round(hwToClinical(state.localHttpMaxAngle)) : state.hwCpmMaxDeg;
    const localMinHw = state.localHttpMinAngle !== null ? state.localHttpMinAngle : clinicalToHw(state.hwCpmMinDeg);
    const localMaxHw = state.localHttpMaxAngle !== null ? state.localHttpMaxAngle : clinicalToHw(state.hwCpmMaxDeg);

    const localCanSend = isOnline && isTech && state.localHttpPendingAction === null;
    if (el.startBtn) {
      el.startBtn.disabled = !localCanSend || localTherapyStatus === "RUNNING" || localTherapyStatus === "PAUSED";
      el.startBtn.setAttribute("data-busy", String(state.localHttpPendingAction === "command"));
    }
    if (el.stopBtn) {
      el.stopBtn.disabled = !localCanSend;
    }
    if (el.resetPositionBtn) {
      el.resetPositionBtn.disabled = !localCanSend || localTherapyStatus === "RUNNING";
    }
    if (el.resetBtn) {
      el.resetBtn.disabled = state.localHttpPendingAction !== null;
    }

    if (isSoftLocal && localTgt > 0) {
      el.cycleCount.textContent = `${localDone} / ${localTgt}`;
      const lp = Math.round((localDone / localTgt) * 100);
      el.cycleProgressText.textContent = tr("monitoring.stepProgressFmt", {
        steps: localDone,
        total: localTgt,
        pct: lp
      });
    } else if (state.localHttpTherapyMode === "cpm" && localTgt > 0) {
      el.cycleCount.textContent = `${localDone} / ${localTgt}`;
      const lp = Math.round((localDone / localTgt) * 100);
      el.cycleProgressText.textContent = tr("monitoring.simProgressCycleFmt", {
        cycles: localDone,
        target: localTgt,
        pct: lp
      });
    } else {
      el.cycleCount.textContent = isOnline && state.localHttpTherapyMode === "manual" ? "0 / 1" : "--";
      el.cycleProgressText.textContent = tr("monitoring.hwDurationActive");
    }

    const durToUseSec =
      isOnline && (localTherapyStatus === "RUNNING" || localTherapyStatus === "PAUSED") && state.localHttpElapsedSec !== null
        ? state.localHttpElapsedSec
        : state.localHttpDurationSec;
    if (isOnline && durToUseSec !== null) {
      el.durationDisplay.textContent = formatDuration(durToUseSec * 1000);
      el.durationStatusText.textContent = tr("monitoring.hwDurationActive");
    } else {
      el.durationDisplay.textContent = "--:--:--";
      el.durationStatusText.textContent = tr("monitoring.hwDurationUnavailable");
    }

    if ((state.localHttpTherapyMode === "cpm" || isSoftLocal) && state.localHttpMinAngle !== null && state.localHttpMaxAngle !== null) {
      el.targetRangeLabel.textContent = tr("monitoring.targetRangeFmt", {
        min: localMinClin,
        max: localMaxClin
      });
    } else if (state.localHttpTargetAngle !== null) {
      el.targetRangeLabel.textContent = `TARGET: ${Math.round(hwToClinical(state.localHttpTargetAngle))}° (${state.localHttpTargetAngle.toFixed(0)}° HW)`;
    } else {
      el.targetRangeLabel.textContent = `TARGET: ${state.hwCpmMinDeg}°–${state.hwCpmMaxDeg}°`;
    }

    const localPhaseReadable = formatTherapyDirectionLabel(state.localHttpDirection);
    const localRomSummary = isSoftLocal
      ? tr("monitoring.activeSoftSummaryFmt", {
          start: state.localHttpSoftStartDeg !== null ? state.localHttpSoftStartDeg : state.hwSoftStartDeg,
          end: state.localHttpSoftEndDeg !== null ? state.localHttpSoftEndDeg : state.hwSoftEndDeg,
          step: state.localHttpSoftStepDeg !== null ? state.localHttpSoftStepDeg : state.hwSoftStepDeg,
          pause: state.localHttpSoftPauseSec !== null ? state.localHttpSoftPauseSec : state.hwSoftPauseSec
        })
      : state.localHttpTherapyMode === "manual"
        ? tr("monitoring.activeManualTargetFmt", {
            clin: Math.round(hwToClinical(state.localHttpTargetAngle || state.hwTargetAngle)),
            hw: Math.round(state.localHttpTargetAngle || state.hwTargetAngle)
          })
        : tr("monitoring.activeRomFmt", {
            min: localMinClin,
            max: localMaxClin,
            hwMin: Math.round(localMinHw),
            hwMax: Math.round(localMaxHw)
          });
    updateTherapyStatusAndPauseChrome(
      localTherapyStatus,
      localPhaseReadable,
      localDone,
      localTgt,
      state.localHttpRemainingSec || 0,
      localRomSummary,
      tr("monitoring.activeSpeedFmt", { speed: state.localHttpSpeedPct || state.hwSpeedPct }),
      !localCanSend
    );

    // 3 Separated Statuses: Connection, Monitoring, Sensor (+ Magnet)
    if (!isOnline) {
      el.motionPhaseBadge.setAttribute("data-state", connState === "connecting" ? "connecting" : "offline");
      el.motionPhaseBadge.textContent =
        connState === "connecting" ? tr("monitoring.phaseConnecting") : tr("monitoring.phaseMqttOffline");
      el.deviceStatusDetail.textContent =
        connState === "connecting" ? tr("monitoring.publicHttpConnecting") : tr("monitoring.publicHttpOffline");
    } else if (state.localHttpMotorActive && state.localHttpDirection && state.localHttpDirection !== "NONE") {
      el.motionPhaseBadge.setAttribute("data-state", state.localHttpDirection === "EXTENSION" ? "extension" : "flexion");
      el.motionPhaseBadge.textContent = localPhaseReadable;
      el.deviceStatusDetail.textContent = tr("monitoring.publicHttpOnline");
    } else if (monOn) {
      el.motionPhaseBadge.setAttribute("data-state", "active");
      el.motionPhaseBadge.textContent = tr("monitoring.hdrMonOn");
      el.deviceStatusDetail.textContent = tr("monitoring.publicHttpOnline");
    } else {
      el.motionPhaseBadge.setAttribute("data-state", "idle");
      el.motionPhaseBadge.textContent = tr("monitoring.hdrMonOff");
      el.deviceStatusDetail.textContent = tr("monitoring.publicHttpOnline");
    }

    if (el.monitoringStatusDetail) {
      el.monitoringStatusDetail.textContent = !isOnline
        ? tr("monitoring.monStatusUnknown")
        : monOn
          ? tr("monitoring.monStatusOnConfirmed")
          : tr("monitoring.monStatusOffConfirmed");
    }

    if (el.headerMonitoringBadge && el.headerMonitoringDot && el.headerMonitoringText) {
      el.headerMonitoringBadge.setAttribute(
        "data-state",
        !isOnline ? "offline" : monOn ? "active" : "idle"
      );
      el.headerMonitoringDot.className = !isOnline
        ? "led-square led-muted"
        : monOn
          ? "led-square led-teal"
          : "led-square led-amber";
      el.headerMonitoringText.textContent = cleanStatusCardValue(
        !isOnline
          ? tr("monitoring.hdrMonUnknown")
          : monOn
            ? tr("monitoring.hdrMonOn")
            : tr("monitoring.hdrMonOff")
      );
    }

    // Sensor AS5600 & Magnet status
    if (!isOnline) {
      el.as5600StatusBadge.setAttribute("data-state", "waiting");
      el.as5600StatusBadge.textContent = tr("monitoring.sensorWaitBadge");
      el.as5600ReadingInfo.textContent = tr("monitoring.sensorWaitHttpDetail");
      el.headerSensorBadge.setAttribute("data-state", "waiting");
      el.headerSensorDot.className = "led-square led-muted";
      el.headerSensorText.textContent = cleanStatusCardValue(
        isTech
          ? tr("monitoring.sensorWaitHdr")
          : tr("monitoring.sensorWaitHdrPublic")
      );
    } else if (magnetCondition !== "ok" && magnetCondition !== "too_weak") {
      const faultRaw =
        magnetCondition === "i2c_error"
          ? "I2C ERROR"
          : magnetCondition === "too_strong"
            ? tr("monitoring.magnetStrongVal")
            : magnetCondition === "missing"
              ? tr("monitoring.magnetNotFoundVal")
              : tr("monitoring.sensorErrBadge");
      el.as5600StatusBadge.setAttribute("data-state", "error");
      el.as5600StatusBadge.textContent = tr("monitoring.sensorErrBadge");
      el.as5600ReadingInfo.textContent = tr("monitoring.sensorErrDetail", { raw: faultRaw });
      el.headerSensorBadge.setAttribute("data-state", "error");
      el.headerSensorDot.className = "led-square led-red";
      el.headerSensorText.textContent = cleanStatusCardValue(
        isTech
          ? tr("monitoring.sensorErrHdr", { raw: faultRaw })
          : tr("monitoring.sensorErrHdrPublic")
      );
    } else {
      el.as5600StatusBadge.setAttribute("data-state", "online");
      el.as5600StatusBadge.textContent = tr("monitoring.sensorOkBadge", { raw: "CONNECTED" });
      el.as5600ReadingInfo.textContent = hasAngle
        ? `I²C 0x36 · ${state.localHttpAngle.toFixed(1)}°`
        : tr("monitoring.sensorOkDetail", { raw: "CONNECTED" });
      el.headerSensorBadge.setAttribute("data-state", "online");
      el.headerSensorDot.className = "led-square led-teal";
      el.headerSensorText.textContent = cleanStatusCardValue(
        isTech
          ? tr("monitoring.sensorOkHdr", { raw: "CONNECTED" })
          : tr("monitoring.sensorOkHdrPublic")
      );
    }

    if (el.magnetStatusBadge) {
      if (!isOnline) {
        el.magnetStatusBadge.setAttribute("data-state", "idle");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetUnknownVal");
      } else if (magnetCondition === "ok") {
        el.magnetStatusBadge.setAttribute("data-state", "online");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetDetectedVal");
      } else if (magnetCondition === "too_weak") {
        el.magnetStatusBadge.setAttribute("data-state", "paused");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetWeakWarnVal");
      } else if (magnetCondition === "too_strong") {
        el.magnetStatusBadge.setAttribute("data-state", "error");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetStrongVal");
      } else if (magnetCondition === "i2c_error") {
        el.magnetStatusBadge.setAttribute("data-state", "error");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetI2cErrVal");
      } else if (magnetCondition === "invalid") {
        el.magnetStatusBadge.setAttribute("data-state", "error");
        el.magnetStatusBadge.textContent = tr("monitoring.sensorErrBadge");
      } else {
        el.magnetStatusBadge.setAttribute("data-state", "error");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetNotFoundVal");
      }
    }

    if (el.kneeSvg) {
      el.kneeSvg.setAttribute("data-fault", isOnline && magnetCondition !== "ok" && magnetCondition !== "too_weak" ? "true" : "false");
    }

    el.headerConnBadge.setAttribute("data-state", connState);
    el.connCardPill.setAttribute("data-state", connState);
    el.connCardPill.textContent = connBadgeText;
    el.headerConnText.textContent = cleanStatusCardValue(
      isOnline
        ? tr("monitoring.hdrHttpOnline")
        : connState === "connecting"
          ? tr("monitoring.hdrHttpConnecting")
          : tr("monitoring.hdrHttpOffline")
    );

    let navDotClass = "led-red";
    if (isOnline) {
      el.headerConnDot.className = "led-square led-teal";
      el.modeMqttDot.className = "led-square led-teal";
      navDotClass = "led-teal";
    } else if (connState === "connecting") {
      el.headerConnDot.className = "led-square led-amber";
      el.modeMqttDot.className = "led-square led-amber";
      navDotClass = "led-amber";
    } else {
      el.headerConnDot.className = "led-square led-red";
      el.modeMqttDot.className = "led-square led-red";
    }

    el.modeOperationDetail.textContent = tr("monitoring.modeOpHttp");
    el.brokerDeviceLabel.textContent = tr("monitoring.regEspLabel");
    if (el.publicDeviceConnDetail) {
      el.publicDeviceConnDetail.textContent = isOnline
        ? tr("monitoring.publicHttpOnline")
        : connState === "connecting"
          ? tr("monitoring.publicHttpConnecting")
          : tr("monitoring.publicHttpOffline");
    }
    el.espStatusDetail.textContent = isOnline
      ? tr("monitoring.espHttpConnected", { url: state.localHttpUrl })
      : tr("monitoring.espHttpOffline", { url: state.localHttpUrl });
    if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiHttpAp");
    if (el.mqttConnRegisterDetail) el.mqttConnRegisterDetail.textContent = tr("monitoring.mqttNotUsedInHttp");

    const localActuatorView = resolveActuatorView(
      state.localHttpMotorState,
      state.localHttpTargetAngle,
      connState,
      isOnline && state.localHttpMotorActive === true
    );
    if (el.actuatorStatusBadge) {
      el.actuatorStatusBadge.setAttribute("data-state", localActuatorView.badgeState);
      el.actuatorStatusBadge.textContent = localActuatorView.badgeText;
    }
    if (el.actuatorStatusNote) {
      el.actuatorStatusNote.textContent = localActuatorView.noteText;
    }

    el.lastTelemetryDetail.textContent = lastTimeStr;
    el.sessionStateDetail.textContent = tr(state.localHttpReasonKey, state.localHttpReasonParams);
    el.rateOrProtocolLabel.textContent = tr("monitoring.regRateOrProtocolMqtt");
    el.rateOrProtocolDetail.textContent = tr("monitoring.regRateHttpVal");

    if (state.importedHistory) {
      el.chartSubtitle.textContent = tr("monitoring.importedChartSubtitle", {
        file: state.importedHistory.fileName,
        count: state.importedHistory.rows.length
      });
      el.chartEmptyHint.hidden = true;
    } else {
      if (state.localHttpLastAt && hasAngle) {
        el.chartSubtitle.textContent = tr("monitoring.chartSubtitleHttpLive", {
          clock: formatClock(state.localHttpLastAt)
        });
      } else {
        el.chartSubtitle.textContent = tr("monitoring.chartSubtitleHttpNoData");
      }
      setChartEmptyHintHtml(
        !isOnline
          ? tr("monitoring.chartEmptyHttpOffline")
          : monOn
            ? tr("monitoring.chartEmptyHttpOnlineWait")
            : tr("monitoring.chartEmptyHttpOnlineOff")
      );
      el.chartEmptyHint.hidden = state.mqttSamples.length > 0;
    }

    renderHomeSnapshot({
      pillState,
      sourceLabel,
      angleDisplay,
      connSummary: el.publicDeviceConnDetail
        ? el.publicDeviceConnDetail.textContent
        : connBadgeText,
      actuatorSummary: localActuatorView.badgeText,
      noteText: isOnline
        ? tr("home.snapshotNoteMqttOnlinePublic")
        : tr("home.snapshotNoteMqttWaitingPublic"),
      navDotClass
    });
  }

  function renderMqttUI() {
    if (state.hwTransport === "local_http") {
      renderLocalHttpHardwareUI();
      return;
    }

    const isTech = state.audience === "technical";
    const cfg = getMqttConfig();
    const connState = state.mqttConnState; // "connecting" | "online" | "offline"
    const connBadgeText =
      connState === "online"
        ? tr("monitoring.connOnline")
        : connState === "connecting"
          ? tr("monitoring.connConnecting")
          : tr("monitoring.connOffline");

    const cmdPending = isMqttCommandPending();
    const canSendCommand = connState === "online" && !cmdPending && isTech;
    const mqttTherapyStatus = connState === "online"
      ? (state.mqttTherapyStatus || (state.mqttMotorState === "OFFLINE" ? "OFFLINE" : "IDLE"))
      : "OFFLINE";

    el.startBtn.disabled = !canSendCommand || mqttTherapyStatus === "RUNNING" || mqttTherapyStatus === "PAUSED";
    el.stopBtn.disabled = !canSendCommand;
    if (el.resetPositionBtn) {
      el.resetPositionBtn.disabled = !canSendCommand || mqttTherapyStatus === "RUNNING";
    }
    el.resetBtn.disabled = cmdPending;
    el.startBtn.setAttribute(
      "data-busy",
      String(state.mqttCmd.status === "sending" && state.mqttCmd.pendingCommand === "START")
    );
    el.stopBtn.setAttribute(
      "data-busy",
      String(state.mqttCmd.status === "sending" && state.mqttCmd.pendingCommand === "STOP")
    );

    const sensorView = formatSensorStatusInfo(state.mqttSensorStatus);
    const devStatus = (state.mqttDeviceStatus || "").trim().toLowerCase();
    const mqttActuatorView = resolveActuatorView(
      state.mqttMotorState,
      state.mqttTargetAngle !== null ? state.mqttTargetAngle : state.hwTargetAngle,
      connState,
      false
    );
    const isMovingState = mqttActuatorView.isMoving;
    const isDeviceFault =
      (devStatus !== "" && DEVICE_FAULT_KEYWORDS.some((kw) => devStatus.includes(kw))) ||
      state.mqttMotorState === "TIMEOUT_STOP" ||
      state.mqttMotorState === "FAULT_STOP";
    const isEspReportedOffline = devStatus === "offline" || state.mqttMotorState === "OFFLINE";
    const isEspActive =
      connState === "online" && (state.mqttHasTelemetry || (devStatus !== "" && !isEspReportedOffline));

    // Honest data source classification
    let sourceLabel = tr("common.noData");
    let pillState = connState;
    if (sensorView.isError) {
      sourceLabel = tr("common.sensorDisconnected");
      pillState = "error";
    } else if (state.mqttHasTelemetry) {
      sourceLabel = isTech
        ? tr("common.physicalSensorMqtt")
        : tr("common.physicalSensorPublic");
      pillState = connState === "online" ? "online" : "offline";
    } else if ((connState === "online" || connState === "connecting") && !isEspReportedOffline) {
      sourceLabel = tr("common.awaitingData");
      pillState = "waiting";
    }

    const lastTimeStr = state.mqttLastTelemetryAt
      ? formatClock(state.mqttLastTelemetryAt)
      : connState === "online" && !isEspReportedOffline
        ? tr("common.awaitingData")
        : tr("common.noData");

    if (el.monitoringSourcePill) {
      el.monitoringSourcePill.setAttribute("data-state", pillState);
      el.monitoringSourcePill.textContent = sourceLabel.toUpperCase();
    }
    if (el.primaryDataSourceVal) el.primaryDataSourceVal.textContent = sourceLabel;
    if (el.primaryLastUpdatedVal) el.primaryLastUpdatedVal.textContent = lastTimeStr;
    if (el.primaryCalibrationVal) {
      el.primaryCalibrationVal.textContent = formatCalibrationStatusLabel(state.mqttCalibrated);
    }
    if (el.registerDataSourceDetail) el.registerDataSourceDetail.textContent = sourceLabel;

    const hasValidMqttAngle =
      state.mqttHasTelemetry &&
      state.mqttAngle !== null &&
      !sensorView.isError &&
      state.mqttAngleValid !== false;

    let angleDisplay = "--";
    if (hasValidMqttAngle) {
      const clinicalMqttAngle = hwToClinical(state.mqttAngle);
      angleDisplay = clinicalMqttAngle.toFixed(1);
      const isOverScale = state.mqttAngle > HW_MAX_ANGLE || state.mqttAngle < HW_MIN_ANGLE;
      setVisualAngleTarget(clinicalMqttAngle);
      if (el.primaryHwAngleVal) {
        el.primaryHwAngleVal.textContent = `${state.mqttAngle.toFixed(1)}° HW`;
      }
      const velForUi = connState === "offline" ? null : telemetryVel.degPerSec;
      const motionBeamActive =
        connState === "online" &&
        (isMovingState || (velForUi !== null && Math.abs(velForUi) >= 0.4));
      syncVelocityAndMotionChrome(velForUi, motionBeamActive);

      const rawTargetNum = state.mqttTargetAngle !== null ? state.mqttTargetAngle : state.hwTargetAngle;
      const activeTargetDisplay = `${Math.round(hwToClinical(rawTargetNum))}° (${rawTargetNum.toFixed(0)}° HW)`;

      if (connState === "offline") {
        el.angleDescription.textContent = isOverScale
          ? tr("monitoring.descMqttOfflineOverScale", { angle: angleDisplay, maxScale: MAX_SCALE_ANGLE })
          : tr("monitoring.descMqttOfflineWithVal", { angle: angleDisplay });
      } else if (isOverScale) {
        const devNote = state.mqttDeviceStatus
          ? tr("monitoring.devStatusNoteFmt", { status: state.mqttDeviceStatus })
          : "";
        el.angleDescription.textContent =
          tr("monitoring.descMqttOverScale", {
            angle: angleDisplay,
            maxScale: MAX_SCALE_ANGLE,
            devNote
          }) + tr("monitoring.descAngleOutOfRangeNote", { angle: `${angleDisplay}° (${state.mqttAngle.toFixed(1)}° HW)` });
      } else if (isMovingState) {
        el.angleDescription.textContent = tr("monitoring.descMqttMotionPaused", {
          target: activeTargetDisplay,
          dir: state.mqttDirection || "ACTIVE"
        });
      } else if (state.mqttMotorState === "TARGET_REACHED") {
        el.angleDescription.textContent = tr("monitoring.descMqttTargetReached", {
          target: activeTargetDisplay,
          angle: angleDisplay
        });
      } else if (state.mqttDeviceStatus) {
        el.angleDescription.textContent = tr("monitoring.descMqttWithStatus", {
          status: state.mqttDeviceStatus
        });
      } else {
        el.angleDescription.textContent = tr("monitoring.descMqttStreaming");
      }
      if (state.mqttMagnetTooWeak && !state.mqttMagnetTooStrong) {
        el.angleDescription.textContent += tr("monitoring.descMqttMagnetWeakWarn");
      }
      if (state.mqttCalibrated === false) {
        el.angleDescription.textContent += tr("monitoring.descUncalibratedNote");
      }
    } else {
      cancelVisualAngleTween();
      visualAnim.currentAngle = MIN_KNEE_ANGLE;
      visualAnim.targetAngle = MIN_KNEE_ANGLE;
      if (el.primaryHwAngleVal) {
        el.primaryHwAngleVal.textContent = "--° HW";
      }
      syncVelocityAndMotionChrome(null, connState === "online" && isMovingState);
      el.angleValue.textContent = "--";
      updateKneeDiagram(MIN_KNEE_ANGLE, { hasData: false });
      if (sensorView.isError) {
        el.angleDescription.textContent = tr("monitoring.descMqttInvalidSensor", {
          status: state.mqttSensorStatus || "SENSOR ERROR"
        });
      } else if (isMovingState && connState === "online") {
        const rawTgt = state.mqttTargetAngle !== null ? state.mqttTargetAngle : state.hwTargetAngle;
        el.angleDescription.textContent = tr("monitoring.descMqttMotionPaused", {
          target: `${Math.round(hwToClinical(rawTgt))}°`,
          dir: state.mqttDirection || "ACTIVE"
        });
      } else if (connState === "online" && !isEspReportedOffline) {
        el.angleDescription.textContent = isTech
          ? tr("monitoring.descMqttOnlineWaitingTech")
          : tr("monitoring.descMqttOnlineWaitingPublic");
      } else {
        el.angleDescription.textContent = isTech
          ? tr("monitoring.descMqttNoDataTech")
          : tr("monitoring.descMqttNoDataPublic");
      }
    }

    const isSoftMqtt = state.mqttTherapyMode === "soft_flex";
    const mqttDoneCycles = isSoftMqtt
      ? (state.mqttCompletedSteps !== null ? state.mqttCompletedSteps : 0)
      : (state.mqttCycles !== null ? state.mqttCycles : 0);
    const mqttTgtCycles = isSoftMqtt
      ? (state.mqttTotalSteps !== null ? state.mqttTotalSteps : 0)
      : (state.mqttTargetCycles !== null ? state.mqttTargetCycles : 0);
    const mqttMinClin = state.mqttMinAngle !== null ? Math.round(hwToClinical(state.mqttMinAngle)) : state.hwCpmMinDeg;
    const mqttMaxClin = state.mqttMaxAngle !== null ? Math.round(hwToClinical(state.mqttMaxAngle)) : state.hwCpmMaxDeg;
    const mqttMinHw = state.mqttMinAngle !== null ? state.mqttMinAngle : clinicalToHw(state.hwCpmMinDeg);
    const mqttMaxHw = state.mqttMaxAngle !== null ? state.mqttMaxAngle : clinicalToHw(state.hwCpmMaxDeg);

    if (isSoftMqtt && mqttTgtCycles > 0) {
      el.cycleCount.textContent = `${mqttDoneCycles} / ${mqttTgtCycles}`;
      const pct = Math.round((mqttDoneCycles / mqttTgtCycles) * 100);
      el.cycleProgressText.textContent = tr("monitoring.stepProgressFmt", {
        steps: mqttDoneCycles,
        total: mqttTgtCycles,
        pct
      });
    } else if (state.mqttTherapyMode === "cpm" && mqttTgtCycles > 0) {
      el.cycleCount.textContent = `${mqttDoneCycles} / ${mqttTgtCycles}`;
      const pct = Math.round((mqttDoneCycles / mqttTgtCycles) * 100);
      el.cycleProgressText.textContent = tr("monitoring.simProgressCycleFmt", {
        cycles: mqttDoneCycles,
        target: mqttTgtCycles,
        pct
      });
    } else if (state.mqttTherapyMode === "manual") {
      el.cycleCount.textContent = state.mqttMotorState === "TARGET_REACHED" ? "1 / 1" : "0 / 1";
      el.cycleProgressText.textContent = tr("monitoring.mqttCycleSource");
    } else {
      el.cycleCount.textContent = state.mqttCycles !== null ? String(state.mqttCycles) : "--";
      el.cycleProgressText.textContent =
        state.mqttHasTelemetry
          ? tr("monitoring.mqttCycleSource")
          : connState === "online" && !isEspReportedOffline
            ? tr("monitoring.mqttWaitingCycle")
            : tr("common.noData");
    }

    el.durationDisplay.textContent =
      state.mqttDurationSec !== null ? formatDuration(state.mqttDurationSec * 1000) : "--:--:--";
    el.durationStatusText.textContent = state.mqttHasTelemetry
      ? tr("monitoring.mqttDurSource")
      : connState === "online" && !isEspReportedOffline
        ? tr("monitoring.mqttWaitingDur")
        : tr("common.noData");

    if ((state.mqttTherapyMode === "cpm" || isSoftMqtt) && state.mqttMinAngle !== null && state.mqttMaxAngle !== null) {
      el.targetRangeLabel.textContent = tr("monitoring.targetRangeFmt", {
        min: mqttMinClin,
        max: mqttMaxClin
      });
    } else if (state.mqttTargetAngle !== null) {
      el.targetRangeLabel.textContent = `TARGET: ${Math.round(hwToClinical(state.mqttTargetAngle))}° (${state.mqttTargetAngle.toFixed(0)}° HW)`;
    } else {
      el.targetRangeLabel.textContent = `TARGET: ${state.hwCpmMinDeg}°–${state.hwCpmMaxDeg}°`;
    }

    const mqttPhaseReadable = formatTherapyDirectionLabel(state.mqttDirection);
    const mqttRomSummary = isSoftMqtt
      ? tr("monitoring.activeSoftSummaryFmt", {
          start: state.mqttSoftStartDeg !== null ? state.mqttSoftStartDeg : state.hwSoftStartDeg,
          end: state.mqttSoftEndDeg !== null ? state.mqttSoftEndDeg : state.hwSoftEndDeg,
          step: state.mqttSoftStepDeg !== null ? state.mqttSoftStepDeg : state.hwSoftStepDeg,
          pause: state.mqttSoftPauseSec !== null ? state.mqttSoftPauseSec : state.hwSoftPauseSec
        })
      : state.mqttTherapyMode === "manual"
        ? tr("monitoring.activeManualTargetFmt", {
            clin: Math.round(hwToClinical(state.mqttTargetAngle || state.hwTargetAngle)),
            hw: Math.round(state.mqttTargetAngle || state.hwTargetAngle)
          })
        : tr("monitoring.activeRomFmt", {
            min: mqttMinClin,
            max: mqttMaxClin,
            hwMin: Math.round(mqttMinHw),
            hwMax: Math.round(mqttMaxHw)
          });

    updateTherapyStatusAndPauseChrome(
      mqttTherapyStatus,
      mqttPhaseReadable,
      mqttDoneCycles,
      mqttTgtCycles,
      state.mqttRemainingSec || 0,
      mqttRomSummary,
      tr("monitoring.activeSpeedFmt", { speed: state.mqttSpeedPct || state.hwSpeedPct }),
      !canSendCommand
    );

    const isMqttMonitoringActive =
      connState === "online" &&
      !isEspReportedOffline &&
      (state.mqttMonitoring === true ||
        (state.mqttMonitoring === null &&
          (devStatus === "running" || devStatus === "active" || isMovingState || state.mqttHasTelemetry)));
    if (el.monitoringStatusDetail) {
      el.monitoringStatusDetail.textContent =
        connState !== "online" || isEspReportedOffline
          ? tr("monitoring.monStatusUnknown")
          : isMqttMonitoringActive
            ? tr("monitoring.monStatusOnConfirmed")
            : tr("monitoring.monStatusOffConfirmed");
    }
    if (el.headerMonitoringBadge && el.headerMonitoringDot && el.headerMonitoringText) {
      const monBadgeState =
        connState !== "online" || isEspReportedOffline
          ? "offline"
          : isMqttMonitoringActive
            ? "active"
            : "idle";
      el.headerMonitoringBadge.setAttribute("data-state", monBadgeState);
      el.headerMonitoringDot.className =
        monBadgeState === "active"
          ? "led-square led-teal"
          : monBadgeState === "idle"
            ? "led-square led-amber"
            : "led-square led-muted";
      el.headerMonitoringText.textContent = cleanStatusCardValue(
        monBadgeState === "active"
          ? tr("monitoring.hdrMonOn")
          : monBadgeState === "idle"
            ? tr("monitoring.hdrMonOff")
            : tr("monitoring.hdrMonUnknown")
      );
    }
    if (el.magnetStatusBadge) {
      const hasMagnetInfo =
        Boolean(state.mqttMagnetStatus) ||
        state.mqttMagnetTooWeak ||
        state.mqttMagnetTooStrong ||
        sensorView.isError ||
        hasValidMqttAngle;

      if (!hasMagnetInfo) {
        el.magnetStatusBadge.setAttribute("data-state", "idle");
        el.magnetStatusBadge.textContent = tr("monitoring.magnetUnknownVal");
      } else {
        const mqttMagKind = classifyAs5600Condition({
          sensorOk: !sensorView.isError,
          magnetOk: !sensorView.isError,
          weakFlag: state.mqttMagnetTooWeak,
          strongFlag: state.mqttMagnetTooStrong,
          sensorStatus: state.mqttSensorStatus,
          magnetStatus: state.mqttMagnetStatus,
          angleValidFlag: state.mqttAngleValid !== false
        });
        if (mqttMagKind === "too_weak") {
          el.magnetStatusBadge.setAttribute("data-state", "paused");
          el.magnetStatusBadge.textContent = tr("monitoring.magnetWeakWarnVal");
        } else if (mqttMagKind === "too_strong") {
          el.magnetStatusBadge.setAttribute("data-state", "error");
          el.magnetStatusBadge.textContent = tr("monitoring.magnetStrongVal");
        } else if (mqttMagKind === "i2c_error") {
          el.magnetStatusBadge.setAttribute("data-state", "error");
          el.magnetStatusBadge.textContent = tr("monitoring.magnetI2cErrVal");
        } else if (mqttMagKind === "missing" || mqttMagKind === "invalid") {
          el.magnetStatusBadge.setAttribute("data-state", "error");
          el.magnetStatusBadge.textContent = tr("monitoring.magnetNotFoundVal");
        } else {
          el.magnetStatusBadge.setAttribute("data-state", "online");
          el.magnetStatusBadge.textContent = tr("monitoring.magnetDetectedVal");
        }
      }
    }

    // Device & Phase Status

    if (connState === "offline") {
      el.motionPhaseBadge.setAttribute("data-state", "offline");
      el.motionPhaseBadge.textContent = tr("monitoring.phaseMqttOffline");
      el.deviceStatusDetail.textContent = state.mqttDeviceStatus
        ? tr("monitoring.mqttStatusOfflineDev", { status: state.mqttDeviceStatus })
        : tr("monitoring.mqttStatusOfflinePlain");
    } else if (isDeviceFault) {
      el.motionPhaseBadge.setAttribute("data-state", "error");
      el.motionPhaseBadge.textContent = tr("monitoring.phaseDevicePrefix", {
        status: state.mqttDeviceStatus.toUpperCase()
      });
      el.deviceStatusDetail.textContent = state.mqttDeviceStatus;
    } else if (devStatus === "running" || devStatus === "active") {
      el.motionPhaseBadge.setAttribute("data-state", "flexion");
      el.motionPhaseBadge.textContent = tr("monitoring.phaseDevicePrefix", {
        status: state.mqttDeviceStatus.toUpperCase()
      });
      el.deviceStatusDetail.textContent = state.mqttDeviceStatus;
    } else if (state.mqttDeviceStatus) {
      el.motionPhaseBadge.setAttribute("data-state", "idle");
      el.motionPhaseBadge.textContent = tr("monitoring.phaseDevicePrefix", {
        status: state.mqttDeviceStatus.toUpperCase()
      });
      el.deviceStatusDetail.textContent = state.mqttDeviceStatus;
    } else {
      el.motionPhaseBadge.setAttribute("data-state", "idle");
      el.motionPhaseBadge.textContent =
        connState === "online" ? tr("monitoring.phaseAwaitingTelemetry") : tr("monitoring.phaseConnecting");
      el.deviceStatusDetail.textContent = tr("monitoring.mqttStatusAwaiting");
    }

    // Sensor AS5600 register & header
    el.as5600StatusBadge.setAttribute("data-state", sensorView.badgeState);
    el.as5600StatusBadge.textContent = sensorView.badgeText;
    el.as5600ReadingInfo.textContent =
      state.mqttHasTelemetry && state.mqttAngle !== null
        ? `${sensorView.detailText} · ${state.mqttAngle.toFixed(1)}°`
        : sensorView.detailText;

    el.headerSensorBadge.setAttribute("data-state", sensorView.badgeState);
    el.headerSensorDot.className = `led-square ${sensorView.headerLed}`;
    el.headerSensorText.textContent = cleanStatusCardValue(sensorView.headerText);

    if (el.kneeSvg) {
      el.kneeSvg.setAttribute(
        "data-fault",
        sensorView.badgeState === "error" || isDeviceFault ? "true" : "false"
      );
    }

    // Connection Badges
    el.headerConnBadge.setAttribute("data-state", connState);
    el.connCardPill.setAttribute("data-state", connState);
    el.connCardPill.textContent = connBadgeText;
    if (isTech) {
      el.headerConnText.textContent = cleanStatusCardValue(
        tr("monitoring.hdrMqttFmt", { state: connBadgeText })
      );
    } else {
      el.headerConnText.textContent = cleanStatusCardValue(
        connState === "online"
          ? tr("monitoring.hdrMqttFmtPublicOnline")
          : connState === "connecting"
            ? tr("monitoring.hdrMqttFmtPublicConnecting")
            : tr("monitoring.hdrMqttFmtPublicOffline")
      );
    }

    let navDotClass = "led-red";
    if (connState === "online") {
      el.headerConnDot.className = "led-square led-teal";
      el.modeMqttDot.className = "led-square led-teal";
      navDotClass = "led-teal";
    } else if (connState === "connecting") {
      el.headerConnDot.className = "led-square led-amber";
      el.modeMqttDot.className = "led-square led-amber";
      navDotClass = "led-amber";
    } else {
      el.headerConnDot.className = "led-square led-red";
      el.modeMqttDot.className = "led-square led-red";
    }

    // Distinct ESP32 / Wi-Fi / MQTT / Public Connectivity / Actuator rows
    el.modeOperationDetail.textContent = tr("monitoring.modeOpMqtt");
    el.brokerDeviceLabel.textContent = tr("monitoring.regEspLabel");

    let publicConnText = tr("monitoring.publicConnDisconnected");
    if (connState === "online") {
      if (isEspReportedOffline) {
        publicConnText = tr("monitoring.publicConnOfflineDevice");
        el.espStatusDetail.textContent = tr("monitoring.espOfflineFmt");
        if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiEspOffline");
      } else if (isEspActive) {
        publicConnText = tr("monitoring.publicConnOnlineActive");
        el.espStatusDetail.textContent = tr("monitoring.espConnectedFmt", { host: cfg.host });
        if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiConnectedViaBroker");
      } else {
        publicConnText = tr("monitoring.publicConnOnlineWaiting");
        el.espStatusDetail.textContent = tr("monitoring.espAwaitingFmt", { host: cfg.host });
        if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiAwaiting");
      }
      if (el.mqttConnRegisterDetail) el.mqttConnRegisterDetail.textContent = tr("monitoring.mqttConnOnlineVal");
    } else if (connState === "connecting") {
      publicConnText = tr("monitoring.publicConnConnecting");
      el.espStatusDetail.textContent = tr("monitoring.espDisconnectedFmt", { host: cfg.host });
      if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiUnverified");
      if (el.mqttConnRegisterDetail) el.mqttConnRegisterDetail.textContent = tr("monitoring.mqttConnConnectingVal");
    } else {
      publicConnText = tr("monitoring.publicConnDisconnected");
      el.espStatusDetail.textContent = tr("monitoring.espDisconnectedFmt", { host: cfg.host });
      if (el.wifiStatusDetail) el.wifiStatusDetail.textContent = tr("monitoring.wifiUnverified");
      if (el.mqttConnRegisterDetail) el.mqttConnRegisterDetail.textContent = tr("monitoring.mqttConnOfflineVal");
    }

    if (el.publicDeviceConnDetail) {
      el.publicDeviceConnDetail.textContent = publicConnText;
    }

    if (el.actuatorStatusBadge) {
      el.actuatorStatusBadge.setAttribute("data-state", mqttActuatorView.badgeState);
      el.actuatorStatusBadge.textContent = mqttActuatorView.badgeText;
    }
    if (el.actuatorStatusNote) {
      el.actuatorStatusNote.textContent = mqttActuatorView.noteText;
    }

    el.mqttTopicsDetail.textContent = `${cfg.topics.telemetry}, ${cfg.topics.status}, ${cfg.topics.ack}`;
    el.mqttCmdTopicDetail.textContent = `POST ${COMMAND_API_ENDPOINT}`;
    el.lastTelemetryDetail.textContent = lastTimeStr;
    el.sessionStateDetail.textContent = tr(state.mqttReasonKey, state.mqttReasonParams);
    el.rateOrProtocolLabel.textContent = tr("monitoring.regRateOrProtocolMqtt");
    el.rateOrProtocolDetail.textContent = tr("monitoring.regRateMqttVal");

    // Command & ACK Panel
    const cmdState = state.mqttCmd.status;
    const cmdBadgeText = getCommandBadgeLabel(cmdState);
    el.mqttCommandPanel.setAttribute("data-state", cmdState);
    el.mqttCmdBadge.setAttribute("data-state", cmdState);
    el.mqttCmdBadge.textContent = cmdBadgeText;
    el.mqttCmdMessage.textContent = tr(state.mqttCmd.msgKey, state.mqttCmd.msgParams);

    if (state.mqttCmd.lastCommand && state.mqttCmd.updatedAt) {
      el.mqttCmdRegisterDetail.textContent = `${cmdBadgeText} (${state.mqttCmd.lastCommand} · ${formatClock(state.mqttCmd.updatedAt)})`;
    } else if (state.mqttCmd.lastCommand) {
      el.mqttCmdRegisterDetail.textContent = `${cmdBadgeText} (${state.mqttCmd.lastCommand})`;
    } else {
      el.mqttCmdRegisterDetail.textContent = cmdBadgeText;
    }

    if (state.importedHistory) {
      el.chartSubtitle.textContent = tr("monitoring.importedChartSubtitle", {
        file: state.importedHistory.fileName,
        count: state.importedHistory.rows.length
      });
      el.chartEmptyHint.hidden = true;
    } else {
      if (state.mqttLastTelemetryAt) {
        const updatedClock = formatClock(state.mqttLastTelemetryAt);
        el.chartSubtitle.textContent = isTech
          ? tr("monitoring.chartSubtitleMqttWithTimeTech", { time: updatedClock })
          : tr("monitoring.chartSubtitleMqttWithTimePublic", { time: updatedClock });
      } else {
        el.chartSubtitle.textContent = isTech
          ? tr("monitoring.chartSubtitleMqttNoDataTech")
          : tr("monitoring.chartSubtitleMqttNoDataPublic");
      }

      const chartConnLabel = isEspReportedOffline
        ? tr("monitoring.mqttStatusOfflinePlain")
        : connBadgeText;
      setChartEmptyHintHtml(
        connState === "online" && !isEspReportedOffline
          ? isTech
            ? tr("monitoring.chartEmptyMqttOnlineTech")
            : tr("monitoring.chartEmptyMqttOnlinePublic")
          : isTech
            ? tr("monitoring.chartEmptyMqttOfflineTech", { conn: chartConnLabel })
            : tr("monitoring.chartEmptyMqttOfflinePublic", { conn: chartConnLabel })
      );
      el.chartEmptyHint.hidden = state.mqttSamples.length > 0;
    }

    renderHomeSnapshot({
      pillState,
      sourceLabel,
      angleDisplay,
      connSummary: isTech
        ? tr("monitoring.hdrMqttFmt", { state: connBadgeText })
        : publicConnText,
      actuatorSummary: mqttActuatorView.badgeText,
      noteText:
        connState === "online"
          ? isTech
            ? tr("home.snapshotNoteMqttOnlineTech")
            : tr("home.snapshotNoteMqttOnlinePublic")
          : isTech
            ? tr("home.snapshotNoteMqttWaitingTech")
            : tr("home.snapshotNoteMqttWaitingPublic"),
      navDotClass
    });
  }

  function renderUI() {
    renderModeControls();
    if (state.mode === "simulation") {
      renderSimulationUI();
    } else {
      renderMqttUI();
    }
    syncHowStageDetail();
    updateChartInspectReadout();
  }

  function formatChartPointLabel(pt) {
    const timeLabel =
      state.mode === "mqtt" && pt.clockLabel ? pt.clockLabel : `${(pt.tMs / 1000).toFixed(1)}s`;
    const axisMin = MIN_KNEE_ANGLE;
    const axisMax = MAX_SCALE_ANGLE;
    const suffix =
      pt.angle < axisMin || pt.angle > axisMax
        ? tr("monitoring.chartInspectOutRange")
        : "";
    return {
      time: timeLabel,
      angle: pt.angle.toFixed(1),
      suffix
    };
  }

  function updateChartInspectReadout() {
    if (!el.chartInspectReadout || !el.chartInspectText) return;
    if (!plottedPoints.length) {
      el.chartInspectReadout.setAttribute("data-pinned", "false");
      el.chartInspectText.textContent = tr("monitoring.chartInspectHint");
      if (el.chartUnpinBtn) el.chartUnpinBtn.hidden = true;
      return;
    }

    if (state.selectedSampleIndex !== null && plottedPoints[state.selectedSampleIndex]) {
      const formatted = formatChartPointLabel(plottedPoints[state.selectedSampleIndex]);
      el.chartInspectReadout.setAttribute("data-pinned", "true");
      el.chartInspectText.textContent =
        tr("monitoring.chartInspectPinned", {
          time: formatted.time,
          angle: formatted.angle
        }) + formatted.suffix;
      if (el.chartUnpinBtn) el.chartUnpinBtn.hidden = false;
      return;
    }

    if (el.chartUnpinBtn) el.chartUnpinBtn.hidden = true;
    if (state.hoverSampleIndex !== null && plottedPoints[state.hoverSampleIndex]) {
      const formatted = formatChartPointLabel(plottedPoints[state.hoverSampleIndex]);
      el.chartInspectReadout.setAttribute("data-pinned", "false");
      el.chartInspectText.textContent =
        tr("monitoring.chartInspectHover", {
          time: formatted.time,
          angle: formatted.angle
        }) + formatted.suffix;
      return;
    }

    el.chartInspectReadout.setAttribute("data-pinned", "false");
    el.chartInspectText.textContent = tr("monitoring.chartInspectHint");
  }

  /* ------------------------------------------------------------------------
     Real-Time Angle Waveform Chart (HiDPI Canvas)
     ------------------------------------------------------------------------ */
  function getActiveSamples() {
    if (state.mode === "mqtt" && state.importedHistory) {
      return state.importedHistory.rows;
    }
    return state.mode === "mqtt" ? state.mqttSamples : state.samples;
  }

  function resizeChartCanvas() {
    if (!el.chartContainer || !el.angleChart) return;
    const rect = el.chartContainer.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    chartWidth = rect.width;
    chartHeight = rect.height;

    el.angleChart.width = Math.round(chartWidth * dpr);
    el.angleChart.height = Math.round(chartHeight * dpr);

    chartCtx = el.angleChart.getContext("2d");
    chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    drawChart();
  }

  function cancelChartAnim() {
    if (chartAnim.rafId !== null) {
      window.cancelAnimationFrame(chartAnim.rafId);
      chartAnim.rafId = null;
    }
    chartAnim.tipStartMs = 0;
    chartAnim.revealStartMs = 0;
  }

  function scheduleChartAnimFrame() {
    if (chartAnim.rafId !== null || prefersReducedMotion()) return;
    const step = () => {
      chartAnim.rafId = null;
      drawChart();
    };
    chartAnim.rafId = window.requestAnimationFrame(step);
  }

  function triggerChartSampleAnim() {
    if (prefersReducedMotion() || state.activeRoute !== "monitoring" || state.importedHistory) return;
    chartAnim.tipStartMs = performance.now();
    scheduleChartAnimFrame();
  }

  function triggerChartRevealAnim() {
    if (prefersReducedMotion() || state.activeRoute !== "monitoring") return;
    chartAnim.revealStartMs = performance.now();
    scheduleChartAnimFrame();
  }

  function drawChart() {
    if (!chartCtx || chartWidth <= 0 || chartHeight <= 0) return;

    const ctx = chartCtx;
    const padLeft = 44;
    const padRight = 18;
    const padTop = 18;
    const padBottom = 28;
    const plotW = chartWidth - padLeft - padRight;
    const plotH = chartHeight - padTop - padBottom;

    ctx.clearRect(0, 0, chartWidth, chartHeight);
    if (plotW <= 10 || plotH <= 10) return;

    const isHwMode = state.mode === "mqtt";
    const axisMin = MIN_KNEE_ANGLE;
    const axisMax = MAX_SCALE_ANGLE;
    const mapY = (angle) =>
      padTop + plotH - ((clamp(angle, axisMin, axisMax) - axisMin) / (axisMax - axisMin)) * plotH;

    const isImported = Boolean(isHwMode && state.importedHistory);
    const samples = getActiveSamples();
    const latestSampleT = samples.length > 0 ? samples[samples.length - 1].tMs : 0;

    const windowSpanMs = isImported ? Math.max(1000, latestSampleT) : CHART_WINDOW_MS;
    const maxT = isImported ? windowSpanMs : Math.max(CHART_WINDOW_MS, latestSampleT);
    const minT = isImported ? 0 : Math.max(0, maxT - CHART_WINDOW_MS);
    const mapX = (tMs) => padLeft + ((tMs - minT) / windowSpanMs) * plotW;

    // Unified clinical 0–90 deg horizontal Y subdivisions + major axis across all modes
    const minorTicks = [15, 45, 75];
    minorTicks.forEach((deg) => {
      const y = Math.round(mapY(deg)) + 0.5;
      ctx.beginPath();
      ctx.strokeStyle = "rgba(241, 245, 247, 0.032)";
      ctx.lineWidth = 1;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
    });

    const yTicks = [0, 30, 60, 90];
    ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    yTicks.forEach((deg) => {
      const y = Math.round(mapY(deg)) + 0.5;
      ctx.beginPath();
      ctx.strokeStyle =
        deg === axisMin ? "rgba(241, 245, 247, 0.22)" : "rgba(241, 245, 247, 0.08)";
      ctx.lineWidth = 1;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = "#8296a0";
      ctx.fillText(`${deg}°`, padLeft - 8, y);
    });

    // Vertical X axis grid (minor + major)
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    if (isImported) {
      const minorSteps = 8;
      for (let m = 1; m < minorSteps; m += 2) {
        const mx = Math.round(padLeft + (plotW * m) / minorSteps) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = "rgba(241, 245, 247, 0.028)";
        ctx.lineWidth = 1;
        ctx.moveTo(mx, padTop);
        ctx.lineTo(mx, padTop + plotH);
        ctx.stroke();
      }
      const steps = 4;
      for (let i = 0; i <= steps; i += 1) {
        const secVal = (windowSpanMs / 1000) * (i / steps);
        const x = Math.round(padLeft + (plotW * i) / steps) + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = "rgba(241, 245, 247, 0.065)";
        ctx.lineWidth = 1;
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();

        ctx.fillStyle = "#8296a0";
        ctx.fillText(`${secVal.toFixed(secVal >= 10 ? 0 : 1)}s`, x, padTop + plotH + 7);
      }
    } else {
      const minorStartSec = Math.ceil(minT / 5000) * 5;
      for (let sec = minorStartSec; sec <= Math.floor(maxT / 1000); sec += 5) {
        if (sec % 10 === 0) continue;
        const mx = Math.round(mapX(sec * 1000)) + 0.5;
        if (mx < padLeft || mx > padLeft + plotW) continue;
        ctx.beginPath();
        ctx.strokeStyle = "rgba(241, 245, 247, 0.028)";
        ctx.lineWidth = 1;
        ctx.moveTo(mx, padTop);
        ctx.lineTo(mx, padTop + plotH);
        ctx.stroke();
      }
      const startSec = Math.ceil(minT / 10000) * 10;
      for (let sec = startSec; sec <= Math.floor(maxT / 1000); sec += 10) {
        const x = Math.round(mapX(sec * 1000)) + 0.5;
        if (x < padLeft || x > padLeft + plotW) continue;
        ctx.beginPath();
        ctx.strokeStyle = "rgba(241, 245, 247, 0.065)";
        ctx.lineWidth = 1;
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();

        ctx.fillStyle = "#8296a0";
        ctx.fillText(`${sec}s`, x, padTop + plotH + 7);
      }
    }

    // Resolve clinical min/max reference lines across Simulation & Hardware modes
    let refMinDeg = state.minAngle;
    let refMaxDeg = state.maxAngle;
    if (isHwMode) {
      const isLocal = state.hwTransport === "local_http";
      const hwMode = isLocal ? state.localHttpTherapyMode : state.mqttTherapyMode;
      const hwMin = isLocal ? state.localHttpMinAngle : state.mqttMinAngle;
      const hwMax = isLocal ? state.localHttpMaxAngle : state.mqttMaxAngle;
      const hwTgt = isLocal
        ? (state.localHttpTargetAngle !== null ? state.localHttpTargetAngle : state.hwTargetAngle)
        : (state.mqttTargetAngle !== null ? state.mqttTargetAngle : state.hwTargetAngle);

      if ((hwMode === "cpm" || hwMode === "soft_flex") && hwMin !== null && hwMax !== null) {
        refMinDeg = clamp(hwToClinical(hwMin), axisMin, axisMax);
        refMaxDeg = clamp(hwToClinical(hwMax), axisMin, axisMax);
      } else if (state.hwSubMode === "soft_flex") {
        const sLow = Math.min(state.hwSoftStartDeg, state.hwSoftEndDeg);
        const sHigh = Math.max(state.hwSoftStartDeg, state.hwSoftEndDeg);
        refMinDeg = clamp(hwToClinical(sLow), axisMin, axisMax);
        refMaxDeg = clamp(hwToClinical(sHigh), axisMin, axisMax);
      } else if (state.hwSubMode === "cpm") {
        refMinDeg = clamp(state.hwCpmMinDeg, axisMin, axisMax);
        refMaxDeg = clamp(state.hwCpmMaxDeg, axisMin, axisMax);
      } else {
        refMinDeg = 0;
        refMaxDeg = clamp(hwToClinical(hwTgt), axisMin, axisMax);
      }
    }

    // Minimum angle reference line + badge
    if (refMinDeg > 0) {
      const minRefY = Math.round(mapY(refMinDeg)) + 0.5;
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.56)";
      ctx.lineWidth = 1.1;
      ctx.moveTo(padLeft, minRefY);
      ctx.lineTo(padLeft + plotW, minRefY);
      ctx.stroke();
      ctx.restore();

      const minLabel = tr("monitoring.chartMinBadge", { deg: refMinDeg });
      ctx.font = '500 10.5px "IBM Plex Sans", "Segoe UI", sans-serif';
      const minBadgeW = ctx.measureText(minLabel).width + 12;
      const minBadgeH = 18;
      const minBadgeX = padLeft + 6;
      const minBadgeY =
        minRefY - minBadgeH - 4 >= padTop ? minRefY - minBadgeH - 4 : minRefY + 4;
      ctx.save();
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(minBadgeX, minBadgeY, minBadgeW, minBadgeH, 4);
      } else {
        ctx.rect(minBadgeX, minBadgeY, minBadgeW, minBadgeH);
      }
      ctx.fillStyle = "rgba(11, 17, 20, 0.90)";
      ctx.fill();
      ctx.strokeStyle = "rgba(52, 211, 153, 0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#34d399";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(minLabel, minBadgeX + minBadgeW / 2, minBadgeY + minBadgeH / 2 + 0.5);
    }

    // Target / maximum angle reference line
    const refAngle = clamp(refMaxDeg, axisMin, axisMax);
    const targetY = Math.round(mapY(refAngle)) + 0.5;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "rgba(100, 227, 214, 0.52)";
    ctx.lineWidth = 1.25;
    ctx.moveTo(padLeft, targetY);
    ctx.lineTo(padLeft + plotW, targetY);
    ctx.stroke();
    ctx.restore();

    const targetLabel = tr("monitoring.chartTargetBadge", { deg: refAngle });
    ctx.font = '500 10.5px "IBM Plex Sans", "Segoe UI", sans-serif';
    const badgeTextW = ctx.measureText(targetLabel).width;
    const badgeW = badgeTextW + 12;
    const badgeH = 18;
    const badgeX = padLeft + plotW - badgeW - 4;
    const badgeY = targetY - badgeH - 4 >= padTop ? targetY - badgeH - 4 : targetY + 4;
    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
    } else {
      ctx.rect(badgeX, badgeY, badgeW, badgeH);
    }
    ctx.fillStyle = "rgba(11, 17, 20, 0.90)";
    ctx.fill();
    ctx.strokeStyle = "rgba(46, 196, 182, 0.40)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#64e3d6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(targetLabel, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);

    // Angle trace
    const visibleSamples = isImported
      ? samples
      : samples.filter((s) => s.tMs >= minT - SAMPLE_INTERVAL_MS);
    plottedPoints = [];

    if (visibleSamples.length > 0) {
      visibleSamples.forEach((sample) => {
        const px = clamp(mapX(sample.tMs), padLeft, padLeft + plotW);
        const py = mapY(sample.angle);
        plottedPoints.push({
          x: px,
          y: py,
          tMs: sample.tMs,
          angle: sample.angle,
          clockLabel: sample.clockLabel || ""
        });
      });

      const nowMs = performance.now();
      const reduceMotion = prefersReducedMotion();

      // Smooth sweep reveal when CSV is imported
      let revealClipW = plotW;
      let needsAnotherFrame = false;
      if (isImported && chartAnim.revealStartMs > 0 && !reduceMotion) {
        const rawT = Math.min(1, (nowMs - chartAnim.revealStartMs) / chartAnim.revealDurationMs);
        const easedReveal = 1 - Math.pow(1 - rawT, 3);
        revealClipW = Math.max(2, plotW * easedReveal);
        if (rawT < 1) {
          needsAnotherFrame = true;
        } else {
          chartAnim.revealStartMs = 0;
        }
      } else {
        chartAnim.revealStartMs = 0;
      }

      // Smooth leading-segment tip interpolation + arrival halo when new sample arrives
      let tipEase = 1;
      if (!isImported && chartAnim.tipStartMs > 0 && !reduceMotion && plottedPoints.length >= 2) {
        const rawTipT = Math.min(1, (nowMs - chartAnim.tipStartMs) / chartAnim.tipDurationMs);
        tipEase = 1 - Math.pow(1 - rawTipT, 3);
        if (rawTipT < 1) {
          needsAnotherFrame = true;
        } else {
          chartAnim.tipStartMs = 0;
        }
      } else if (!isImported && chartAnim.tipStartMs > 0) {
        chartAnim.tipStartMs = 0;
      }

      const drawPoints =
        tipEase < 1 && plottedPoints.length >= 2
          ? plottedPoints.map((pt, idx) => {
              if (idx !== plottedPoints.length - 1) return pt;
              const prev = plottedPoints[plottedPoints.length - 2];
              return {
                ...pt,
                x: prev.x + (pt.x - prev.x) * tipEase,
                y: prev.y + (pt.y - prev.y) * tipEase
              };
            })
          : plottedPoints;

      ctx.save();
      if (isImported && revealClipW < plotW) {
        ctx.beginPath();
        ctx.rect(padLeft - 6, padTop - 6, revealClipW + 12, plotH + 12);
        ctx.clip();
      }

      if (drawPoints.length >= 2) {
        const areaGrad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        if (isImported) {
          areaGrad.addColorStop(0, "rgba(240, 180, 76, 0.24)");
          areaGrad.addColorStop(0.55, "rgba(240, 180, 76, 0.08)");
          areaGrad.addColorStop(1, "rgba(11, 17, 20, 0.0)");
        } else {
          areaGrad.addColorStop(0, "rgba(46, 196, 182, 0.26)");
          areaGrad.addColorStop(0.55, "rgba(46, 196, 182, 0.08)");
          areaGrad.addColorStop(1, "rgba(11, 17, 20, 0.0)");
        }

        ctx.beginPath();
        ctx.moveTo(drawPoints[0].x, padTop + plotH);
        drawPoints.forEach((pt) => ctx.lineTo(pt.x, pt.y));
        ctx.lineTo(drawPoints[drawPoints.length - 1].x, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = areaGrad;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(drawPoints[0].x, drawPoints[0].y);
        for (let i = 1; i < drawPoints.length; i += 1) {
          ctx.lineTo(drawPoints[i].x, drawPoints[i].y);
        }
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = isImported
          ? "rgba(240, 180, 76, 0.18)"
          : "rgba(46, 196, 182, 0.18)";
        ctx.lineWidth = 6;
        ctx.stroke();

        ctx.strokeStyle = isImported ? "#f0b44c" : "#2ec4b6";
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      const lastPt = drawPoints[drawPoints.length - 1];
      if (!isImported && tipEase < 1) {
        const pulseRadius = 7 + tipEase * 8;
        const pulseAlpha = (1 - tipEase) * 0.30;
        ctx.beginPath();
        ctx.arc(lastPt.x, lastPt.y, pulseRadius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(100, 227, 214, ${pulseAlpha.toFixed(3)})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(lastPt.x, lastPt.y, 9, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(100, 227, 214, 0.14)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(lastPt.x, lastPt.y, 5.6, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(46, 196, 182, 0.28)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(lastPt.x, lastPt.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = isImported ? "#f0b44c" : "#64e3d6";
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = "#0b1114";
      ctx.stroke();
      ctx.restore();

      if (state.selectedSampleIndex !== null && plottedPoints[state.selectedSampleIndex]) {
        const sp = plottedPoints[state.selectedSampleIndex];
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = "rgba(240, 180, 76, 0.65)";
        ctx.lineWidth = 1.25;
        ctx.moveTo(sp.x, padTop);
        ctx.lineTo(sp.x, padTop + plotH);
        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = "rgba(240, 180, 76, 0.25)";
        ctx.moveTo(padLeft, sp.y);
        ctx.lineTo(padLeft + plotW, sp.y);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(240, 180, 76, 0.22)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = "#f0b44c";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#0b1114";
        ctx.stroke();
      }

      if (state.hoverSampleIndex !== null && plottedPoints[state.hoverSampleIndex]) {
        const hp = plottedPoints[state.hoverSampleIndex];
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "rgba(100, 227, 214, 0.46)";
        ctx.lineWidth = 1;
        ctx.moveTo(hp.x, padTop);
        ctx.lineTo(hp.x, padTop + plotH);
        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = "rgba(241, 245, 247, 0.14)";
        ctx.moveTo(padLeft, hp.y);
        ctx.lineTo(padLeft + plotW, hp.y);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 8.5, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(100, 227, 214, 0.22)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = "#64e3d6";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#0b1114";
        ctx.stroke();
      }

      if (needsAnotherFrame) {
        scheduleChartAnimFrame();
      }
    } else if (state.selectedSampleIndex !== null) {
      state.selectedSampleIndex = null;
    }

    if (state.selectedSampleIndex !== null && !plottedPoints[state.selectedSampleIndex]) {
      state.selectedSampleIndex = null;
    }
    updateChartInspectReadout();
  }

  function findNearestChartPointIndex(clientX) {
    if (!plottedPoints.length || !el.angleChart) return -1;
    const rect = el.angleChart.getBoundingClientRect();
    const localX = clientX - rect.left;

    let nearestIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < plottedPoints.length; i += 1) {
      const diff = Math.abs(plottedPoints[i].x - localX);
      if (diff < minDiff) {
        minDiff = diff;
        nearestIdx = i;
      }
    }
    return minDiff <= 28 ? nearestIdx : -1;
  }

  function handleChartPointerMove(clientX) {
    if (!plottedPoints.length || !el.angleChart || !el.chartTooltip) {
      hideChartTooltip();
      return;
    }

    const nearestIdx = findNearestChartPointIndex(clientX);
    if (nearestIdx === -1) {
      hideChartTooltip();
      return;
    }

    state.hoverSampleIndex = nearestIdx;
    const pt = plottedPoints[nearestIdx];
    const formatted = formatChartPointLabel(pt);
    el.chartTooltip.textContent =
      tr("monitoring.chartTooltipAngle", { time: formatted.time, angle: formatted.angle }) +
      formatted.suffix;
    showChartTooltip();

    const rect = el.angleChart.getBoundingClientRect();
    const minLeft = rect.left + 74;
    const maxLeft = Math.max(minLeft, rect.right - 74);
    const clampedLeft = clamp(rect.left + pt.x, minLeft, maxLeft);
    const clampedTop = clamp(rect.top + pt.y - 12, rect.top + 28, rect.bottom - 14);
    el.chartTooltip.style.left = `${clampedLeft}px`;
    el.chartTooltip.style.top = `${clampedTop}px`;

    drawChart();
  }

  function handleChartSelect(clientX) {
    if (!plottedPoints.length) return;
    const nearestIdx = findNearestChartPointIndex(clientX);
    if (nearestIdx === -1) {
      if (state.selectedSampleIndex !== null) {
        state.selectedSampleIndex = null;
        drawChart();
      }
      return;
    }

    state.selectedSampleIndex = state.selectedSampleIndex === nearestIdx ? null : nearestIdx;
    drawChart();
  }

  function hideChartTooltip() {
    if (state.hoverSampleIndex !== null) {
      state.hoverSampleIndex = null;
      drawChart();
    }
    hideChartTooltipElement();
  }

  /* ------------------------------------------------------------------------
     SIMULATION MODE Loop (Non-Physical Local Kinematics Generator + Dwell + Timer)
     ------------------------------------------------------------------------ */
  function finishSimulationSession(terminalStatus) {
    stopSimulationLoopOnly();
    state.simPhase = terminalStatus === "COMPLETED" ? "completed" : "stopped";
    state.simLastUpdatedAt = new Date();
    if (!state.simSessionRecorded && (state.activeElapsedMs > 0 || state.cycles > 0)) {
      state.simSessionRecorded = true;
      recordTherapySessionHistory({
        sourceKey: "monitoring.sourceSimLabel",
        romText: `${state.minAngle}°–${state.maxAngle}°`,
        cyclesText: `${state.cycles}/${state.targetCycles}`,
        durationSec: Math.floor(state.activeElapsedMs / 1000),
        status: terminalStatus,
        speedText: `${state.cycleDurationSec}s`
      });
    }
  }

  function advanceSimulationPhase(deltaMs) {
    const halfStrokeMs = Math.max(500, (state.cycleDurationSec * 1000) / 2);
    const minDeg = clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
    const maxDeg = clamp(state.maxAngle, minDeg, MAX_SCALE_ANGLE);

    if (state.simPhase !== "flexion" &&
        state.simPhase !== "dwell_flexion" &&
        state.simPhase !== "extension" &&
        state.simPhase !== "dwell_extension") {
      state.simPhase = "flexion";
      state.simStrokeElapsedMs = 0;
      state.simDwellElapsedMs = 0;
    }

    if (state.simPhase === "flexion") {
      state.simStrokeElapsedMs += deltaMs;
      const u = clamp(state.simStrokeElapsedMs / halfStrokeMs, 0, 1);
      state.cycleProgress = u * 0.5;
      state.currentAngle = minDeg + 0.5 * (1 - Math.cos(Math.PI * u)) * (maxDeg - minDeg);
      if (state.simStrokeElapsedMs >= halfStrokeMs) {
        state.currentAngle = maxDeg;
        state.simStrokeElapsedMs = 0;
        if (state.simFlexPauseSec > 0) {
          state.simPhase = "dwell_flexion";
          state.simDwellElapsedMs = 0;
        } else {
          state.simPhase = "extension";
        }
      }
      return;
    }

    if (state.simPhase === "dwell_flexion") {
      state.currentAngle = maxDeg;
      state.cycleProgress = 0.5;
      state.simDwellElapsedMs += deltaMs;
      if (state.simDwellElapsedMs >= state.simFlexPauseSec * 1000) {
        state.simDwellElapsedMs = 0;
        state.simPhase = "extension";
        state.simStrokeElapsedMs = 0;
      }
      return;
    }

    if (state.simPhase === "extension") {
      state.simStrokeElapsedMs += deltaMs;
      const u = clamp(state.simStrokeElapsedMs / halfStrokeMs, 0, 1);
      state.cycleProgress = 0.5 + u * 0.5;
      state.currentAngle = maxDeg - 0.5 * (1 - Math.cos(Math.PI * u)) * (maxDeg - minDeg);
      if (state.simStrokeElapsedMs >= halfStrokeMs) {
        state.currentAngle = minDeg;
        state.simStrokeElapsedMs = 0;
        if (state.simExtPauseSec > 0) {
          state.simPhase = "dwell_extension";
          state.simDwellElapsedMs = 0;
        } else {
          state.cycles += 1;
          addActivityLog("cycle", "monitoring.logCycleDone", {
            cycles: state.cycles,
            min: state.minAngle,
            target: state.maxAngle
          });
          state.simPhase = "flexion";
          state.cycleProgress = 0;
        }
      }
      return;
    }

    if (state.simPhase === "dwell_extension") {
      state.currentAngle = minDeg;
      state.cycleProgress = 0.99;
      state.simDwellElapsedMs += deltaMs;
      if (state.simDwellElapsedMs >= state.simExtPauseSec * 1000) {
        state.simDwellElapsedMs = 0;
        state.cycles += 1;
        addActivityLog("cycle", "monitoring.logCycleDone", {
          cycles: state.cycles,
          min: state.minAngle,
          target: state.maxAngle
        });
        state.simPhase = "flexion";
        state.cycleProgress = 0;
      }
    }
  }

  function calculateSimulatedAngle(progress) {
    const minDeg = clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
    const maxDeg = clamp(state.maxAngle, minDeg, MAX_SCALE_ANGLE);
    const span = maxDeg - minDeg;
    if (span <= 0) return minDeg;
    return clamp(minDeg + 0.5 * (1 - Math.cos(2 * Math.PI * progress)) * span, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
  }

  function animationStep(timestamp) {
    if (state.mode !== "simulation" || !state.isRunning) return;

    if (state.lastFrameTime === null) {
      state.lastFrameTime = timestamp;
    }

    const rawDeltaMs = Math.max(0, timestamp - state.lastFrameTime);
    const deltaMs = Math.min(rawDeltaMs, 250);
    state.lastFrameTime = timestamp;

    state.activeElapsedMs += deltaMs;
    state.sampleAccumulatorMs += deltaMs;

    if (state.simDurationMin > 0 && state.activeElapsedMs >= state.simDurationMin * 60000) {
      state.samples.push({
        tMs: state.activeElapsedMs,
        angle: Number(state.currentAngle.toFixed(1))
      });
      finishSimulationSession("COMPLETED");
      addActivityLog("stop", "monitoring.logSimStopped", {
        angle: state.currentAngle.toFixed(1),
        cycles: state.cycles
      });
      renderUI();
      drawChart();
      return;
    }

    const prevSimAngle = state.currentAngle;
    advanceSimulationPhase(deltaMs);
    simVelocityDegSec = deltaMs > 4 ? (state.currentAngle - prevSimAngle) / (deltaMs / 1000) : 0;

    if (state.cycles >= state.targetCycles) {
      state.cycleProgress = 0;
      state.currentAngle = clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
      state.samples.push({
        tMs: state.activeElapsedMs,
        angle: Number(state.currentAngle.toFixed(1))
      });
      finishSimulationSession("COMPLETED");
      addActivityLog("stop", "monitoring.logSimTargetReached", {
        target: state.targetCycles
      });
      renderUI();
      drawChart();
      return;
    }

    if (state.sampleAccumulatorMs >= SAMPLE_INTERVAL_MS) {
      state.sampleAccumulatorMs %= SAMPLE_INTERVAL_MS;
      state.simLastUpdatedAt = new Date();
      state.samples.push({
        tMs: state.activeElapsedMs,
        angle: Number(state.currentAngle.toFixed(1))
      });

      const cutoff = state.activeElapsedMs - (CHART_WINDOW_MS + 2000);
      while (state.samples.length > 0 && state.samples[0].tMs < cutoff) {
        state.samples.shift();
      }
      if (!prefersReducedMotion()) {
        chartAnim.tipStartMs = performance.now();
      }
      drawChart();
    } else if (chartAnim.tipStartMs > 0) {
      drawChart();
    }

    renderUI();
    state.rafId = window.requestAnimationFrame(animationStep);
  }

  function stopSimulationLoopOnly() {
    state.isRunning = false;
    simVelocityDegSec = 0;
    state.lastFrameTime = null;
    if (state.rafId !== null) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  function startSimulation() {
    if (state.mode !== "simulation" || state.isRunning) return;

    if (state.simPhase === "completed" || state.simPhase === "stopped" || state.cycles >= state.targetCycles) {
      state.cycles = 0;
      state.cycleProgress = 0;
      state.activeElapsedMs = 0;
      state.simStrokeElapsedMs = 0;
      state.simDwellElapsedMs = 0;
      state.samples = [];
    }

    state.simSessionRecorded = false;
    state.isRunning = true;
    state.hasStartedOnce = true;
    state.lastFrameTime = null;
    state.simLastUpdatedAt = new Date();
    state.simPhase = "flexion";
    state.simStrokeElapsedMs = 0;
    state.simDwellElapsedMs = 0;
    state.currentAngle = clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);

    if (state.samples.length === 0) {
      state.samples.push({
        tMs: state.activeElapsedMs,
        angle: Number(state.currentAngle.toFixed(1))
      });
    }

    addActivityLog("start", "monitoring.logSimStarted", {
      min: state.minAngle,
      target: state.maxAngle,
      speed: state.cycleDurationSec
    });
    showToast("info", "monitoring.toastSimStarted", {
      min: state.minAngle,
      max: state.maxAngle
    });

    renderUI();
    drawChart();
    state.rafId = window.requestAnimationFrame(animationStep);
  }

  function pauseOrResumeSimulation() {
    if (state.mode !== "simulation") return;
    if (state.isRunning) {
      state.simPausedPhaseBackup = state.simPhase;
      stopSimulationLoopOnly();
      state.simPhase = "paused";
      state.simLastUpdatedAt = new Date();
      addActivityLog("stop", "monitoring.logSimStopped", {
        angle: state.currentAngle.toFixed(1),
        cycles: state.cycles
      });
      renderUI();
      drawChart();
      return;
    }

    if (state.simPhase === "paused") {
      state.isRunning = true;
      state.lastFrameTime = null;
      state.simPhase = state.simPausedPhaseBackup || "flexion";
      state.simLastUpdatedAt = new Date();
      addActivityLog("start", "monitoring.logSimResumed", {
        angle: state.currentAngle.toFixed(1)
      });
      renderUI();
      drawChart();
      state.rafId = window.requestAnimationFrame(animationStep);
    }
  }

  function stopSimulation() {
    if (state.mode !== "simulation" || (!state.isRunning && state.simPhase !== "paused")) return;

    finishSimulationSession("STOPPED");

    addActivityLog("stop", "monitoring.logSimStopped", {
      angle: state.currentAngle.toFixed(1),
      cycles: state.cycles
    });

    renderUI();
    drawChart();
  }

  function resetSimulation() {
    if (state.mode !== "simulation") return;

    const hasSimData =
      state.hasStartedOnce ||
      state.samples.length > 0 ||
      state.cycles > 0 ||
      state.activeElapsedMs > 0 ||
      state.isRunning;

    if (hasSimData) {
      const confirmed = armConfirmButton(
        el.resetBtn,
        "monitoring.resetLabel",
        "monitoring.resetConfirmBtn"
      );
      if (!confirmed) return;
    }

    const prevSim = hasSimData
      ? {
          hasStartedOnce: state.hasStartedOnce,
          cycleProgress: state.cycleProgress,
          currentAngle: state.currentAngle,
          cycles: state.cycles,
          activeElapsedMs: state.activeElapsedMs,
          simLastUpdatedAt: state.simLastUpdatedAt,
          sampleAccumulatorMs: state.sampleAccumulatorMs,
          samples: state.samples.slice()
        }
      : null;

    stopSimulationLoopOnly();

    state.hasStartedOnce = false;
    state.simPhase = "idle";
    state.simStrokeElapsedMs = 0;
    state.simDwellElapsedMs = 0;
    state.simSessionRecorded = false;
    state.cycleProgress = 0;
    state.currentAngle = 0;
    state.cycles = 0;
    state.activeElapsedMs = 0;
    state.simLastUpdatedAt = null;
    state.sampleAccumulatorMs = 0;
    state.samples = [];
    state.hoverSampleIndex = null;
    state.selectedSampleIndex = null;

    hideChartTooltipElement();

    addActivityLog("reset", "monitoring.logSimReset");
    cancelChartAnim();
    flashControlFeedback(el.resetBtn, "ok", 900);
    renderUI();
    drawChart();

    if (prevSim) {
      showToast(
        "info",
        "monitoring.toastSimReset",
        {},
        {
          actionLabel: tr("monitoring.undoBtn"),
          onAction: () => {
            if (state.mode !== "simulation") return;
            stopSimulationLoopOnly();
            state.hasStartedOnce = prevSim.hasStartedOnce;
            state.cycleProgress = prevSim.cycleProgress;
            state.currentAngle = prevSim.currentAngle;
            state.cycles = prevSim.cycles;
            state.activeElapsedMs = prevSim.activeElapsedMs;
            state.simLastUpdatedAt = prevSim.simLastUpdatedAt;
            state.sampleAccumulatorMs = prevSim.sampleAccumulatorMs;
            state.samples = prevSim.samples;
            state.hoverSampleIndex = null;
            state.selectedSampleIndex = null;
            renderUI();
            drawChart();
            showToast("ok", "monitoring.toastSimRestored");
          }
        }
      );
    }
  }

  /* ------------------------------------------------------------------------
     MQTT MODE Integration (WSS SUBSCRIBE + /api/command + ACK Verification)
     ------------------------------------------------------------------------ */
  function logInvalidPayload(topic, reasonKey) {
    const now = Date.now();
    if (now - state.lastInvalidLogAt < 2500) return;
    state.lastInvalidLogAt = now;
    addActivityLog("warn", "monitoring.logInvalidPayload", { topic, reasonKey });
  }

  function logMqttErrorThrottled(errMsg) {
    const now = Date.now();
    if (errMsg === state.lastErrorLogKey && now - state.lastErrorLogAt < 5000) return;
    state.lastErrorLogKey = errMsg;
    state.lastErrorLogAt = now;
    addActivityLog("warn", "monitoring.logMqttError", { err: errMsg });
  }

  function recordHardwareSample(entry) {
    state.hwRecordedSamples.push({
      timestampIso: entry.timestampIso,
      clockLabel: entry.clockLabel,
      tMs: entry.tMs,
      angle: Number(entry.angle.toFixed(2)),
      hwAngle: Number.isFinite(entry.hwAngle) ? Number(entry.hwAngle.toFixed(2)) : null,
      targetAngle: Number.isFinite(entry.targetAngle) ? Number(entry.targetAngle.toFixed(1)) : null,
      therapyMode: entry.therapyMode || "",
      therapyStatus: entry.therapyStatus || "",
      direction: entry.direction || "",
      completedCycles: Number.isFinite(entry.completedCycles) ? Math.floor(entry.completedCycles) : null,
      completedSteps: Number.isFinite(entry.completedSteps) ? Math.floor(entry.completedSteps) : null,
      motorState: entry.motorState || "",
      speedPct: Number.isFinite(entry.speedPct) ? Math.round(entry.speedPct) : null,
      magnetStatus: entry.magnetStatus || "",
      monitoringStatus: entry.monitoringStatus,
      sensorStatus: entry.sensorStatus,
      deviceStatus: entry.deviceStatus,
      dataSource: entry.dataSource
    });
    if (state.hwRecordedSamples.length > MAX_HW_RECORDS) {
      state.hwRecordedSamples.shift();
    }
  }

  function handleMqttMessage(topic, payloadBuffer) {
    if (state.mode !== "mqtt" || state.hwTransport !== "mqtt") return;

    const cfg = getMqttConfig();
    let rawText = "";
    try {
      rawText =
        typeof payloadBuffer === "string"
          ? payloadBuffer
          : new TextDecoder("utf-8").decode(payloadBuffer);
    } catch (_err) {
      logInvalidPayload(topic, "monitoring.logInvalidUtf8");
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (_err) {
      logInvalidPayload(topic, "monitoring.logInvalidJson");
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      logInvalidPayload(topic, "monitoring.logInvalidObject");
      return;
    }

    if (topic === cfg.topics.telemetry) {
      if (typeof parsed.sensor_status === "string" && parsed.sensor_status.trim()) {
        state.mqttSensorStatus = parsed.sensor_status.trim();
      }
      if (typeof parsed.magnet_status === "string" && parsed.magnet_status.trim()) {
        state.mqttMagnetStatus = parsed.magnet_status.trim();
      }
      if (typeof parsed.magnet_too_weak === "boolean") {
        state.mqttMagnetTooWeak = parsed.magnet_too_weak;
      } else if (state.mqttMagnetStatus && state.mqttMagnetStatus.toUpperCase() === "OK") {
        state.mqttMagnetTooWeak = false;
      }
      if (typeof parsed.magnet_too_strong === "boolean") {
        state.mqttMagnetTooStrong = parsed.magnet_too_strong;
      } else if (state.mqttMagnetStatus && state.mqttMagnetStatus.toUpperCase() === "OK") {
        state.mqttMagnetTooStrong = false;
      }
      if (typeof parsed.device_status === "string" && parsed.device_status.trim()) {
        state.mqttDeviceStatus = parsed.device_status.trim();
      }
      if (typeof parsed.calibrated === "boolean") {
        state.mqttCalibrated = parsed.calibrated;
      }
      if (typeof parsed.monitoring === "boolean") {
        state.mqttMonitoring = parsed.monitoring;
      }
      const nextMotorState = normalizeMotorState(parsed.motor_state);
      if (nextMotorState) {
        state.mqttMotorState = nextMotorState;
      }
      if (parsed.target_angle === null) {
        state.mqttTargetAngle = null;
      } else if (parsed.target_angle !== undefined) {
        const parsedTarget = parseFiniteNumber(parsed.target_angle);
        if (parsedTarget !== null) {
          state.mqttTargetAngle = parsedTarget;
        }
      }

      const mqttStatusCheck = formatSensorStatusInfo(state.mqttSensorStatus);
      const hasAngleValidFlag = typeof parsed.angle_valid === "boolean" ? parsed.angle_valid : true;
      if (mqttStatusCheck.isError || !hasAngleValidFlag) {
        state.mqttHasTelemetry = false;
        state.mqttAngle = null;
        state.mqttPrevAngle = null;
        state.mqttAngleValid = false;
        cancelVisualAngleTween();
        cancelChartAnim();
        renderUI();
        if (!state.importedHistory) {
          drawChart();
        }
        return;
      }

      const angleVal = parseFiniteNumber(parsed.angle);
      if (angleVal === null || angleVal < MIN_TELEMETRY_ANGLE || angleVal > MAX_TELEMETRY_ANGLE) {
        logInvalidPayload(topic, "monitoring.logInvalidAngle");
        return;
      }

      let cyclesVal = null;
      if (parsed.cycles !== undefined) {
        cyclesVal = parseFiniteNumber(parsed.cycles);
        if (cyclesVal === null || cyclesVal < 0) {
          logInvalidPayload(topic, "monitoring.logInvalidCycles");
          return;
        }
      }

      let durationVal = null;
      if (parsed.elapsed_sec !== undefined) {
        durationVal = parseFiniteNumber(parsed.elapsed_sec);
      } else if (parsed.duration !== undefined) {
        durationVal = parseFiniteNumber(parsed.duration);
        if (durationVal === null || durationVal < 0) {
          logInvalidPayload(topic, "monitoring.logInvalidDuration");
          return;
        }
      }

      if (typeof parsed.therapy_mode === "string") {
        state.mqttTherapyMode = parsed.therapy_mode.trim().toLowerCase();
      }
      if (typeof parsed.therapy_status === "string" && parsed.therapy_status.trim()) {
        state.mqttTherapyStatus = parsed.therapy_status.trim().toUpperCase();
      }
      if (typeof parsed.direction === "string" && parsed.direction.trim()) {
        state.mqttDirection = parsed.direction.trim().toUpperCase();
      }
      const parsedMinA = parseFiniteNumber(parsed.min_angle);
      if (parsedMinA !== null) state.mqttMinAngle = parsedMinA;
      const parsedMaxA = parseFiniteNumber(parsed.max_angle);
      if (parsedMaxA !== null) state.mqttMaxAngle = parsedMaxA;
      const parsedDoneC = parseFiniteNumber(parsed.completed_cycles);
      if (parsedDoneC !== null && parsedDoneC >= 0) state.mqttCycles = Math.floor(parsedDoneC);
      const parsedTgtC = parseFiniteNumber(parsed.target_cycles);
      if (parsedTgtC !== null && parsedTgtC >= 0) state.mqttTargetCycles = Math.floor(parsedTgtC);
      const parsedSpd = parseFiniteNumber(parsed.speed_pct);
      if (parsedSpd !== null && parsedSpd >= HW_SPEED_MIN_PCT && parsedSpd <= HW_SPEED_MAX_PCT) {
        state.mqttSpeedPct = Math.round(parsedSpd);
      }
      const parsedRem = parseFiniteNumber(parsed.remaining_sec);
      if (parsedRem !== null && parsedRem >= 0) {
        state.mqttRemainingSec = Math.floor(parsedRem);
      }
      const pSoftStart = parseFiniteNumber(parsed.start_angle);
      if (pSoftStart !== null) state.mqttSoftStartDeg = Math.round(pSoftStart);
      const pSoftEnd = parseFiniteNumber(parsed.end_angle);
      if (pSoftEnd !== null) state.mqttSoftEndDeg = Math.round(pSoftEnd);
      const pSoftStep = parseFiniteNumber(parsed.step_angle);
      if (pSoftStep !== null) state.mqttSoftStepDeg = Math.round(pSoftStep);
      const pSoftPause = parseFiniteNumber(parsed.pause_sec);
      if (pSoftPause !== null) state.mqttSoftPauseSec = Math.round(pSoftPause);
      const pCompSteps = parseFiniteNumber(parsed.completed_steps);
      if (pCompSteps !== null && pCompSteps >= 0) state.mqttCompletedSteps = Math.floor(pCompSteps);
      const pTotSteps = parseFiniteNumber(parsed.total_steps);
      if (pTotSteps !== null && pTotSteps >= 0) state.mqttTotalSteps = Math.floor(pTotSteps);

      const nowDate = new Date();
      state.mqttHasTelemetry = true;
      state.mqttAngleValid = true;
      state.mqttPrevAngle = state.mqttAngle;
      state.mqttAngle = angleVal;
      const clinicalMqttVal = hwToClinical(angleVal);
      updateTelemetryVelocity(clinicalMqttVal, nowDate.getTime());
      if (cyclesVal !== null && parsedDoneC === null) {
        state.mqttCycles = Math.floor(cyclesVal);
      }
      if (durationVal !== null && durationVal >= 0) {
        state.mqttDurationSec = Math.floor(durationVal);
      }

      syncHwSessionHistoryTransition(state.mqttTherapyStatus, {
        sourceKey: "monitoring.sourceMqttLabel",
        therapyMode: state.mqttTherapyMode,
        minAngle: state.mqttMinAngle,
        maxAngle: state.mqttMaxAngle,
        targetAngle: state.mqttTargetAngle,
        completedCycles: state.mqttCycles,
        targetCycles: state.mqttTargetCycles,
        softStartAngle: state.mqttSoftStartDeg,
        softEndAngle: state.mqttSoftEndDeg,
        completedSteps: state.mqttCompletedSteps,
        totalSteps: state.mqttTotalSteps,
        speedPct: state.mqttSpeedPct,
        elapsedSec: state.mqttDurationSec
      });

      state.mqttLastTelemetryAt = nowDate;
      if (state.mqttSamples.length === 0) {
        state.mqttSessionStartMs = nowDate.getTime();
      }
      const tMs = Math.max(0, nowDate.getTime() - state.mqttSessionStartMs);
      const clockLabel = formatClock(nowDate);

      state.mqttSamples.push({
        tMs,
        angle: Number(clinicalMqttVal.toFixed(1)),
        clockLabel
      });

      recordHardwareSample({
        timestampIso: nowDate.toISOString(),
        clockLabel,
        tMs,
        angle: clinicalMqttVal,
        hwAngle: angleVal,
        targetAngle: state.mqttTargetAngle,
        therapyMode: state.mqttTherapyMode,
        therapyStatus: state.mqttTherapyStatus,
        direction: state.mqttDirection,
        completedCycles: state.mqttCycles,
        completedSteps: state.mqttCompletedSteps,
        motorState: state.mqttMotorState,
        speedPct: state.mqttSpeedPct,
        magnetStatus: state.mqttMagnetStatus,
        monitoringStatus: state.mqttMonitoring === false ? "OFF" : "ON",
        sensorStatus: state.mqttSensorStatus || "unknown",
        deviceStatus: state.mqttDeviceStatus || "unknown",
        dataSource: "EMQX MQTT"
      });

      const cutoff = tMs - (CHART_WINDOW_MS + 5000);
      while (state.mqttSamples.length > 0 && state.mqttSamples[0].tMs < cutoff) {
        state.mqttSamples.shift();
      }

      renderUI();
      if (!state.importedHistory) {
        triggerChartSampleAnim();
        drawChart();
      }
      return;
    }

    if (topic === cfg.topics.status) {
      if (typeof parsed.sensor_status === "string" && parsed.sensor_status.trim()) {
        state.mqttSensorStatus = parsed.sensor_status.trim();
      }
      if (typeof parsed.magnet_status === "string" && parsed.magnet_status.trim()) {
        state.mqttMagnetStatus = parsed.magnet_status.trim();
      }
      if (typeof parsed.magnet_too_weak === "boolean") {
        state.mqttMagnetTooWeak = parsed.magnet_too_weak;
      } else if (state.mqttMagnetStatus && state.mqttMagnetStatus.toUpperCase() === "OK") {
        state.mqttMagnetTooWeak = false;
      }
      if (typeof parsed.magnet_too_strong === "boolean") {
        state.mqttMagnetTooStrong = parsed.magnet_too_strong;
      } else if (state.mqttMagnetStatus && state.mqttMagnetStatus.toUpperCase() === "OK") {
        state.mqttMagnetTooStrong = false;
      }
      if (typeof parsed.calibrated === "boolean") {
        state.mqttCalibrated = parsed.calibrated;
      }
      if (typeof parsed.monitoring === "boolean") {
        state.mqttMonitoring = parsed.monitoring;
      }
      const nextMotorState = normalizeMotorState(parsed.motor_state);
      if (nextMotorState) {
        state.mqttMotorState = nextMotorState;
      }
      if (parsed.target_angle === null) {
        state.mqttTargetAngle = null;
      } else if (parsed.target_angle !== undefined) {
        const parsedTarget = parseFiniteNumber(parsed.target_angle);
        if (parsedTarget !== null) {
          state.mqttTargetAngle = parsedTarget;
        }
      }
      const nextDevStatus =
        typeof parsed.device_status === "string" && parsed.device_status.trim()
          ? parsed.device_status.trim()
          : typeof parsed.status === "string" && parsed.status.trim()
            ? parsed.status.trim()
            : null;
      if (nextDevStatus) {
        state.mqttDeviceStatus = nextDevStatus;
      }
      if (typeof parsed.therapy_mode === "string") {
        state.mqttTherapyMode = parsed.therapy_mode.trim().toLowerCase();
      }
      if (typeof parsed.therapy_status === "string" && parsed.therapy_status.trim()) {
        state.mqttTherapyStatus = parsed.therapy_status.trim().toUpperCase();
      }
      if (typeof parsed.direction === "string" && parsed.direction.trim()) {
        state.mqttDirection = parsed.direction.trim().toUpperCase();
      }
      const stMinA = parseFiniteNumber(parsed.min_angle);
      if (stMinA !== null) state.mqttMinAngle = stMinA;
      const stMaxA = parseFiniteNumber(parsed.max_angle);
      if (stMaxA !== null) state.mqttMaxAngle = stMaxA;
      const stDoneC = parseFiniteNumber(parsed.completed_cycles);
      if (stDoneC !== null && stDoneC >= 0) state.mqttCycles = Math.floor(stDoneC);
      const stTgtC = parseFiniteNumber(parsed.target_cycles);
      if (stTgtC !== null && stTgtC >= 0) state.mqttTargetCycles = Math.floor(stTgtC);
      const stSpd = parseFiniteNumber(parsed.speed_pct);
      if (stSpd !== null && stSpd >= HW_SPEED_MIN_PCT && stSpd <= HW_SPEED_MAX_PCT) {
        state.mqttSpeedPct = Math.round(stSpd);
      }
      const stElapsed = parseFiniteNumber(parsed.elapsed_sec);
      if (stElapsed !== null && stElapsed >= 0) state.mqttDurationSec = Math.floor(stElapsed);
      const stRem = parseFiniteNumber(parsed.remaining_sec);
      if (stRem !== null && stRem >= 0) state.mqttRemainingSec = Math.floor(stRem);
      const stSStart = parseFiniteNumber(parsed.start_angle);
      if (stSStart !== null) state.mqttSoftStartDeg = Math.round(stSStart);
      const stSEnd = parseFiniteNumber(parsed.end_angle);
      if (stSEnd !== null) state.mqttSoftEndDeg = Math.round(stSEnd);
      const stSStep = parseFiniteNumber(parsed.step_angle);
      if (stSStep !== null) state.mqttSoftStepDeg = Math.round(stSStep);
      const stSPause = parseFiniteNumber(parsed.pause_sec);
      if (stSPause !== null) state.mqttSoftPauseSec = Math.round(stSPause);
      const stCompSteps = parseFiniteNumber(parsed.completed_steps);
      if (stCompSteps !== null && stCompSteps >= 0) state.mqttCompletedSteps = Math.floor(stCompSteps);
      const stTotSteps = parseFiniteNumber(parsed.total_steps);
      if (stTotSteps !== null && stTotSteps >= 0) state.mqttTotalSteps = Math.floor(stTotSteps);
      if (state.mqttMotorState === "OFFLINE" || (nextDevStatus && nextDevStatus.toUpperCase() === "OFFLINE")) {
        state.mqttMonitoring = false;
        state.mqttTherapyStatus = "OFFLINE";
      }
      syncHwSessionHistoryTransition(state.mqttTherapyStatus, {
        sourceKey: "monitoring.sourceMqttLabel",
        therapyMode: state.mqttTherapyMode,
        minAngle: state.mqttMinAngle,
        maxAngle: state.mqttMaxAngle,
        targetAngle: state.mqttTargetAngle,
        completedCycles: state.mqttCycles,
        targetCycles: state.mqttTargetCycles,
        softStartAngle: state.mqttSoftStartDeg,
        softEndAngle: state.mqttSoftEndDeg,
        completedSteps: state.mqttCompletedSteps,
        totalSteps: state.mqttTotalSteps,
        speedPct: state.mqttSpeedPct,
        elapsedSec: state.mqttDurationSec
      });

      const nextSensorView = formatSensorStatusInfo(state.mqttSensorStatus);
      const isAngleFlagFalse = parsed.angle_valid === false;
      if (nextSensorView.isError || isAngleFlagFalse) {
        state.mqttHasTelemetry = false;
        state.mqttAngle = null;
        state.mqttPrevAngle = null;
        state.mqttAngleValid = false;
        cancelVisualAngleTween();
        cancelChartAnim();
      } else if (parsed.angle_valid === true) {
        state.mqttAngleValid = true;
      }

      const statusNote =
        typeof parsed.message === "string" && parsed.message.trim()
          ? parsed.message.trim()
          : nextDevStatus || "";
      addActivityLog("mqtt", "monitoring.logDeviceStatusMsg", {
        topic,
        note: statusNote || undefined,
        noteKey: statusNote ? undefined : "monitoring.logDeviceStatusUpdated"
      });
      renderUI();
      return;
    }

    if (topic === cfg.topics.ack) {
      handleAckMessage(topic, parsed);
    }
  }

  function handleAckMessage(topic, parsed) {
    const ackCmd = typeof parsed.command === "string" ? parsed.command.trim().toUpperCase() : "";
    const ackStatus = typeof parsed.status === "string" ? parsed.status.trim().toLowerCase() : "";
    const ackMsg =
      typeof parsed.message === "string" && parsed.message.trim() ? parsed.message.trim() : "";
    const ackMotorState = normalizeMotorState(parsed.motor_state);
    const ackTherapyStatus =
      typeof parsed.therapy_status === "string" && parsed.therapy_status.trim()
        ? parsed.therapy_status.trim().toUpperCase()
        : null;
    if (ackTherapyStatus) {
      state.mqttTherapyStatus = ackTherapyStatus;
    }
    const ackTargetAngle =
      parsed.target_angle === null
        ? null
        : parsed.target_angle !== undefined
          ? parseFiniteNumber(parsed.target_angle)
          : undefined;

    if (ackStatus !== "accepted" && ackStatus !== "rejected" && ackStatus !== "error") {
      logInvalidPayload(topic, "monitoring.logInvalidAckStatus");
      return;
    }

    const wasPending = isMqttCommandPending();
    const expectedCmd = state.mqttCmd.pendingCommand;
    if (wasPending && ackCmd && expectedCmd && ackCmd !== expectedCmd) {
      addActivityLog("warn", "monitoring.logUnexpectedAck", {
        cmd: ackCmd,
        status: ackStatus,
        expected: expectedCmd
      });
      return;
    }

    clearMqttCommandTimer();
    const resolvedCmd = ackCmd || expectedCmd || state.mqttCmd.lastCommand || "CMD";
    state.mqttCmd.pendingCommand = null;
    state.mqttCmd.lastCommand = resolvedCmd;
    state.mqttCmd.status = ackStatus;
    state.mqttCmd.updatedAt = new Date();
    if (ackMotorState) {
      state.mqttMotorState = ackMotorState;
    }
    if (ackTargetAngle !== undefined) {
      state.mqttTargetAngle = ackTargetAngle;
    }
    // Never clear last valid angle on START accepted: firmware pauses telemetry while moving

    if (ackStatus === "accepted") {
      state.mqttCmd.msgKey = ackMsg ? "monitoring.ackAcceptedWithMsg" : "monitoring.ackAcceptedNoMsg";
      state.mqttCmd.msgParams = { cmd: resolvedCmd, msg: ackMsg };
      addActivityLog("ack", "monitoring.logAckAccepted", {
        cmd: resolvedCmd,
        detail: ackMsg || undefined,
        detailKey: ackMsg ? undefined : "monitoring.logAckAcceptedDefault"
      });
    } else if (ackStatus === "rejected") {
      state.mqttCmd.msgKey = ackMsg ? "monitoring.ackRejectedWithMsg" : "monitoring.ackRejectedNoMsg";
      state.mqttCmd.msgParams = { cmd: resolvedCmd, msg: ackMsg };
      addActivityLog("warn", "monitoring.logAckRejected", {
        cmd: resolvedCmd,
        detail: ackMsg || undefined,
        detailKey: ackMsg ? undefined : "monitoring.logAckRejectedDefault"
      });
    } else {
      state.mqttCmd.msgKey = ackMsg ? "monitoring.ackErrorWithMsg" : "monitoring.ackErrorNoMsg";
      state.mqttCmd.msgParams = { cmd: resolvedCmd, msg: ackMsg };
      addActivityLog("warn", "monitoring.logAckError", {
        cmd: resolvedCmd,
        detail: ackMsg || undefined,
        detailKey: ackMsg ? undefined : "monitoring.logAckErrorDefault"
      });
    }

    renderUI();
  }

  function failPendingMqttCommandOnDisconnect(reasonKey, rawReason) {
    if (!isMqttCommandPending()) return;
    const pendingCmd = state.mqttCmd.pendingCommand || "CMD";
    clearMqttCommandTimer();
    state.mqttCmd.status = "failed";
    state.mqttCmd.pendingCommand = null;
    state.mqttCmd.updatedAt = new Date();
    state.mqttCmd.msgKey = "monitoring.cmdFailDisconnect";
    state.mqttCmd.msgParams = reasonKey
      ? { cmd: pendingCmd, reasonKey }
      : { cmd: pendingCmd, reason: rawReason || "" };
    addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
  }

  function buildValidatedHwCommandPayload(cmdType) {
    if (cmdType === "STOP" || cmdType === "PAUSE" || cmdType === "RESUME" || cmdType === "RESET_POSITION") {
      return { ok: true, payload: { command: cmdType } };
    }
    if (state.hwSubMode === "soft_flex") {
      const softCheck = validateHwSoftFlexInputs();
      if (!softCheck.ok) {
        return { ok: false, key: softCheck.key, params: softCheck.params };
      }
      state.hwSoftStartDeg = softCheck.startAngle;
      state.hwSoftEndDeg = softCheck.endAngle;
      state.hwSoftStepDeg = softCheck.stepAngle;
      state.hwSoftPauseSec = softCheck.pauseSec;
      state.hwSpeedPct = softCheck.speedPct;
      state.hwSoftDir = softCheck.startAngle < softCheck.endAngle ? "asc" : "desc";
      return {
        ok: true,
        softCheck,
        payload: {
          command: "START",
          mode: "soft_flex",
          start_angle: softCheck.startAngle,
          end_angle: softCheck.endAngle,
          step_angle: softCheck.stepAngle,
          pause_sec: softCheck.pauseSec,
          speed_pct: softCheck.speedPct
        }
      };
    }
    if (state.hwSubMode !== "manual") {
      const cpmCheck = validateHwCpmInputs();
      if (!cpmCheck.ok) {
        return { ok: false, key: cpmCheck.key, params: cpmCheck.params };
      }
      state.hwCpmMinDeg = cpmCheck.minClin;
      state.hwCpmMaxDeg = cpmCheck.maxClin;
      state.hwCpmCycles = cpmCheck.cycles;
      state.hwCpmFlexPauseSec = cpmCheck.flexPauseSec;
      state.hwCpmExtPauseSec = cpmCheck.extPauseSec;
      state.hwCpmDurationMin = cpmCheck.durationMin;
      state.hwSpeedPct = cpmCheck.speedPct;
      return {
        ok: true,
        cpmCheck,
        payload: {
          command: "START",
          mode: "cpm",
          min_angle: cpmCheck.minHw,
          max_angle: cpmCheck.maxHw,
          cycles: cpmCheck.cycles,
          speed_pct: cpmCheck.speedPct,
          flexion_pause_sec: cpmCheck.flexPauseSec,
          extension_pause_sec: cpmCheck.extPauseSec,
          duration_sec: cpmCheck.durationSec
        }
      };
    }

    const rawVal = el.hwTargetInput ? el.hwTargetInput.value : state.hwTargetInputVal;
    const targetAngleInt = parseStrictHardwareTargetAngle(rawVal);
    if (targetAngleInt === null) {
      return { ok: false, key: "monitoring.hwTargetInvalid", params: {} };
    }
    const speedPct = parseStrictIntInRange(el.hwSpeedSlider ? el.hwSpeedSlider.value : state.hwSpeedPct, HW_SPEED_MIN_PCT, HW_SPEED_MAX_PCT) || HW_SPEED_DEFAULT_PCT;
    state.hwTargetAngle = targetAngleInt;
    state.hwTargetInputVal = String(targetAngleInt);
    state.hwSpeedPct = speedPct;
    return {
      ok: true,
      payload: {
        command: "START",
        mode: "manual",
        target_angle: targetAngleInt,
        speed_pct: speedPct
      }
    };
  }

  async function sendMqttCommand(cmdType) {
    if (state.mode !== "mqtt" || state.hwTransport !== "mqtt" || state.audience !== "technical") return;
    if (
      cmdType !== "START" &&
      cmdType !== "PAUSE" &&
      cmdType !== "RESUME" &&
      cmdType !== "STOP" &&
      cmdType !== "RESET_POSITION"
    ) {
      return;
    }

    if (isMqttCommandPending()) return;

    const built = buildValidatedHwCommandPayload(cmdType);
    if (!built.ok) {
      state.hwTargetErr = { key: built.key, params: built.params || {} };
      state.mqttCmd.status = "failed";
      state.mqttCmd.pendingCommand = null;
      state.mqttCmd.lastCommand = cmdType;
      state.mqttCmd.updatedAt = new Date();
      state.mqttCmd.msgKey = built.key;
      state.mqttCmd.msgParams = built.params || {};
      addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
      renderUI();
      return;
    }
    state.hwTargetErr = null;

    if (!mqttClient || !mqttClient.connected || state.mqttConnState !== "online") {
      state.mqttCmd.status = "failed";
      state.mqttCmd.pendingCommand = null;
      state.mqttCmd.lastCommand = cmdType;
      state.mqttCmd.updatedAt = new Date();
      state.mqttCmd.msgKey = "monitoring.cmdFailNotOnline";
      state.mqttCmd.msgParams = {
        cmd: cmdType,
        connKey:
          state.mqttConnState === "connecting" ? "monitoring.connConnecting" : "monitoring.connOffline"
      };
      addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
      renderUI();
      return;
    }

    const cfg = getMqttConfig();
    const payloadObj = built.payload;

    clearMqttCommandTimer();
    const token = mqttClientToken;
    const attemptId = ++state.mqttCmd.attemptSeq;

    state.mqttCmd.status = "sending";
    state.mqttCmd.pendingCommand = cmdType;
    state.mqttCmd.lastCommand = cmdType;
    state.mqttCmd.updatedAt = new Date();

    if (cmdType === "START" && payloadObj.mode === "soft_flex") {
      state.mqttCmd.msgKey = "monitoring.cmdSendingSoftStart";
      state.mqttCmd.msgParams = {
        start: payloadObj.start_angle,
        end: payloadObj.end_angle,
        step: payloadObj.step_angle,
        pause: payloadObj.pause_sec,
        speed: payloadObj.speed_pct,
        endpoint: COMMAND_API_ENDPOINT
      };
    } else if (cmdType === "START" && payloadObj.mode === "cpm") {
      state.mqttCmd.msgKey = "monitoring.cmdSendingCpmStart";
      state.mqttCmd.msgParams = {
        min: hwToClinical(payloadObj.min_angle),
        max: hwToClinical(payloadObj.max_angle),
        hwMin: payloadObj.min_angle,
        hwMax: payloadObj.max_angle,
        cycles: payloadObj.cycles,
        speed: payloadObj.speed_pct,
        endpoint: COMMAND_API_ENDPOINT
      };
    } else if (cmdType === "START") {
      state.mqttCmd.msgKey = "monitoring.cmdSendingStart";
      state.mqttCmd.msgParams = {
        target: payloadObj.target_angle,
        endpoint: COMMAND_API_ENDPOINT
      };
    } else if (cmdType === "RESET_POSITION") {
      state.mqttCmd.msgKey = "monitoring.cmdSendingResetPos";
      state.mqttCmd.msgParams = { endpoint: COMMAND_API_ENDPOINT };
    } else {
      state.mqttCmd.msgKey = "monitoring.cmdStopNonInstantNote";
      state.mqttCmd.msgParams = { cmd: cmdType, endpoint: COMMAND_API_ENDPOINT };
    }

    addActivityLog("mqtt", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
    renderUI();

    const controller = new AbortController();
    const httpTimerId = window.setTimeout(() => controller.abort(), COMMAND_HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(COMMAND_API_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payloadObj),
        signal: controller.signal
      });

      const contentType =
        response && response.headers && typeof response.headers.get === "function"
          ? (response.headers.get("content-type") || "").toLowerCase()
          : "";
      const isOpaqueRedirect = response.type === "opaqueredirect";

      let responseData = null;
      if (!isOpaqueRedirect) {
        try {
          responseData = await response.json();
        } catch (_parseErr) {
          responseData = null;
        }
      }

      if (
        token !== mqttClientToken ||
        state.mode !== "mqtt" ||
        attemptId !== state.mqttCmd.attemptSeq ||
        !isMqttCommandPending()
      ) {
        return;
      }

      const isAccessAuthError =
        isOpaqueRedirect ||
        response.status === 401 ||
        response.status === 403 ||
        (contentType.includes("text/html") && !responseData);

      if (isAccessAuthError) {
        clearMqttCommandTimer();
        state.mqttCmd.status = "failed";
        state.mqttCmd.pendingCommand = null;
        state.mqttCmd.updatedAt = new Date();
        state.mqttCmd.msgKey = "monitoring.cmdFailAuth";
        state.mqttCmd.msgParams = { cmd: cmdType };
        addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
        renderUI();
        return;
      }

      if (!response.ok || !responseData || responseData.ok !== true) {
        clearMqttCommandTimer();
        const errDetail =
          responseData && typeof responseData.error === "string" && responseData.error.trim()
            ? responseData.error.trim()
            : `HTTP ${response.status}`;
        state.mqttCmd.status = "failed";
        state.mqttCmd.pendingCommand = null;
        state.mqttCmd.updatedAt = new Date();
        state.mqttCmd.msgKey = "monitoring.cmdFailHttp";
        state.mqttCmd.msgParams = { cmd: cmdType, detail: errDetail };
        addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
        renderUI();
        return;
      }

      // Wait for confirmation via knee-cpm/ack before marking ACCEPTED
      state.mqttCmd.status = "waiting_ack";
      state.mqttCmd.updatedAt = new Date();
      const timeoutSec = Math.max(1, Math.round(cfg.ackTimeoutMs / 1000));
      state.mqttCmd.msgKey = "monitoring.cmdWaitingAck";
      state.mqttCmd.msgParams = { cmd: cmdType, sec: timeoutSec };

      state.mqttCmd.timeoutId = window.setTimeout(() => {
        if (
          token !== mqttClientToken ||
          state.mode !== "mqtt" ||
          attemptId !== state.mqttCmd.attemptSeq ||
          state.mqttCmd.status !== "waiting_ack"
        ) {
          return;
        }
        state.mqttCmd.timeoutId = null;
        state.mqttCmd.status = "timeout";
        state.mqttCmd.pendingCommand = null;
        state.mqttCmd.updatedAt = new Date();
        state.mqttCmd.msgKey = "monitoring.cmdTimeout";
        state.mqttCmd.msgParams = { cmd: cmdType, sec: timeoutSec };
        addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
        renderUI();
      }, cfg.ackTimeoutMs);

      renderUI();
    } catch (err) {
      if (
        token !== mqttClientToken ||
        state.mode !== "mqtt" ||
        attemptId !== state.mqttCmd.attemptSeq ||
        !isMqttCommandPending()
      ) {
        return;
      }
      clearMqttCommandTimer();
      const isTimeout = err && err.name === "AbortError";
      state.mqttCmd.status = "failed";
      state.mqttCmd.pendingCommand = null;
      state.mqttCmd.updatedAt = new Date();
      state.mqttCmd.msgKey = "monitoring.cmdFailHttp";
      state.mqttCmd.msgParams = isTimeout
        ? { cmd: cmdType, detailKey: "monitoring.cmdErrAbort" }
        : err && err.message
          ? { cmd: cmdType, detail: err.message }
          : { cmd: cmdType, detailKey: "monitoring.cmdErrNetwork" };
      addActivityLog("warn", state.mqttCmd.msgKey, state.mqttCmd.msgParams);
      renderUI();
    } finally {
      window.clearTimeout(httpTimerId);
    }
  }

  function resetMqttLocalDisplay() {
    if (state.mode !== "mqtt" || isMqttCommandPending()) return;

    const hasMqttData =
      state.mqttHasTelemetry ||
      state.mqttSamples.length > 0 ||
      Boolean(state.importedHistory);

    if (hasMqttData) {
      const confirmed = armConfirmButton(
        el.resetBtn,
        "monitoring.resetLabel",
        "monitoring.resetLocalConfirmBtn"
      );
      if (!confirmed) return;
    }

    const prevMqtt = hasMqttData
      ? {
          mqttHasTelemetry: state.mqttHasTelemetry,
          mqttAngle: state.mqttAngle,
          mqttPrevAngle: state.mqttPrevAngle,
          mqttCycles: state.mqttCycles,
          mqttDurationSec: state.mqttDurationSec,
          mqttSensorStatus: state.mqttSensorStatus,
          mqttDeviceStatus: state.mqttDeviceStatus,
          mqttLastTelemetryAt: state.mqttLastTelemetryAt,
          mqttSessionStartMs: state.mqttSessionStartMs,
          localHttpSessionStartMs: state.localHttpSessionStartMs,
          localHttpLastAt: state.localHttpLastAt,
          mqttSamples: state.mqttSamples.slice(),
          importedHistory: state.importedHistory
        }
      : null;

    state.mqttHasTelemetry = false;
    state.mqttAngle = null;
    state.mqttPrevAngle = null;
    state.mqttCycles = null;
    state.mqttDurationSec = null;
    state.mqttSensorStatus = null;
    state.mqttDeviceStatus = null;
    state.mqttMagnetStatus = null;
    state.mqttMagnetTooWeak = false;
    state.mqttMagnetTooStrong = false;
    state.mqttMotorState = null;
    state.mqttTargetAngle = null;
    state.mqttMonitoring = null;
    state.mqttCalibrated = null;
    state.mqttAngleValid = null;
    state.mqttTherapyMode = "none";
    state.mqttTherapyStatus = "IDLE";
    state.mqttDirection = "NONE";
    state.mqttMinAngle = null;
    state.mqttMaxAngle = null;
    state.mqttTargetCycles = null;
    state.mqttCompletedSteps = null;
    state.mqttTotalSteps = null;
    state.mqttSoftStartDeg = null;
    state.mqttSoftEndDeg = null;
    state.mqttSoftStepDeg = null;
    state.mqttSoftPauseSec = null;
    state.mqttRemainingSec = null;
    state.mqttLastTelemetryAt = null;
    state.mqttSessionStartMs = Date.now();
    state.localHttpSessionStartMs = Date.now();
    state.localHttpLastAt = null;
    state.mqttSamples = [];
    resetTelemetryVelocity();
    state.importedHistory = null;
    state.hoverSampleIndex = null;
    state.selectedSampleIndex = null;

    state.mqttCmd.status = "idle";
    state.mqttCmd.pendingCommand = null;
    state.mqttCmd.lastCommand = null;
    state.mqttCmd.updatedAt = null;
    state.mqttCmd.msgKey =
      state.mqttConnState === "online"
        ? "monitoring.cmdResetOnlineHint"
        : "monitoring.cmdResetOfflineHint";
    state.mqttCmd.msgParams = {};

    hideChartTooltipElement();

    addActivityLog("reset", "monitoring.logMqttResetLocal");
    cancelChartAnim();
    flashControlFeedback(el.resetBtn, "ok", 900);
    renderUI();
    drawChart();

    if (prevMqtt) {
      showToast(
        "info",
        "monitoring.toastMqttReset",
        {},
        {
          actionLabel: tr("monitoring.undoBtn"),
          onAction: () => {
            if (state.mode !== "mqtt") return;
            state.mqttHasTelemetry = prevMqtt.mqttHasTelemetry;
            state.mqttAngle = prevMqtt.mqttAngle;
            state.mqttPrevAngle = prevMqtt.mqttPrevAngle;
            state.mqttCycles = prevMqtt.mqttCycles;
            state.mqttDurationSec = prevMqtt.mqttDurationSec;
            state.mqttSensorStatus = prevMqtt.mqttSensorStatus;
            state.mqttDeviceStatus = prevMqtt.mqttDeviceStatus;
            state.mqttLastTelemetryAt = prevMqtt.mqttLastTelemetryAt;
            state.mqttSessionStartMs = prevMqtt.mqttSessionStartMs;
            state.localHttpSessionStartMs = prevMqtt.localHttpSessionStartMs;
            state.localHttpLastAt = prevMqtt.localHttpLastAt;
            state.mqttSamples = prevMqtt.mqttSamples;
            state.importedHistory = prevMqtt.importedHistory;
            state.hoverSampleIndex = null;
            state.selectedSampleIndex = null;
            renderUI();
            drawChart();
            showToast("ok", "monitoring.toastMqttRestored");
          }
        }
      );
    }
  }

  function disconnectMqttClient() {
    clearMqttCommandTimer();
    mqttClientToken += 1;
    if (mqttClient) {
      const oldClient = mqttClient;
      mqttClient = null;
      try {
        oldClient.removeAllListeners();
        oldClient.end(true);
      } catch (_err) {
        // Ignore cleanup errors on disconnected client
      }
    }
  }

  function connectMqttClient() {
    if (state.mode !== "mqtt") return;

    disconnectMqttClient();
    const token = mqttClientToken;
    const cfg = getMqttConfig();

    if (typeof window.mqtt === "undefined" || typeof window.mqtt.connect !== "function") {
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonMissingMqttJs";
      state.mqttReasonParams = {};
      addActivityLog("warn", "monitoring.logMqttMissingLib");
      renderUI();
      return;
    }

    if (!cfg.password || cfg.password.trim() === "") {
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonMissingPassword";
      state.mqttReasonParams = {};
      addActivityLog("warn", "monitoring.logMqttMissingPwd");
      renderUI();
      return;
    }

    const brokerUrl = buildBrokerUrl(cfg);
    const clientId = `knee_dashboard_${Math.random().toString(16).slice(2, 10)}`;

    state.mqttConnState = "connecting";
    state.mqttReconnectAttempts = 0;
    state.mqttReasonKey = "monitoring.reasonConnectingTo";
    state.mqttReasonParams = { host: cfg.host, port: cfg.port };
    addActivityLog("mqtt", "monitoring.logMqttConnecting", { url: brokerUrl });
    renderUI();

    try {
      mqttClient = window.mqtt.connect(brokerUrl, {
        clientId,
        username: cfg.username,
        password: cfg.password,
        clean: true,
        keepalive: 15,
        connectTimeout: 8000,
        reconnectPeriod: 3000,
        reconnectOnConnackError: false
      });
    } catch (err) {
      const errText = err && err.message ? err.message : "Initialization error";
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonConnectError";
      state.mqttReasonParams = { err: errText };
      logMqttErrorThrottled(errText);
      renderUI();
      return;
    }

    mqttClient.on("connect", () => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;

      state.mqttConnState = "online";
      state.mqttReconnectAttempts = 0;
      state.mqttReasonKey = "monitoring.reasonOnlineWss";
      state.mqttReasonParams = {};
      if (!isMqttCommandPending() && state.mqttCmd.status === "idle") {
        state.mqttCmd.msgKey = "monitoring.cmdOnlineIdleHint";
        state.mqttCmd.msgParams = {};
      }
      addActivityLog("mqtt", "monitoring.logMqttConnected");
      showToast("ok", "monitoring.toastDeviceConnected", {
        transportKey: "monitoring.hwTransportMqttLabel"
      });

      const topicsToSubscribe = [cfg.topics.telemetry, cfg.topics.status, cfg.topics.ack];
      mqttClient.subscribe(topicsToSubscribe, { qos: 0 }, (err, granted) => {
        if (token !== mqttClientToken || state.mode !== "mqtt") return;
        if (err) {
          addActivityLog("warn", "monitoring.logMqttSubFail", { err: err.message });
          return;
        }
        const topicNames = Array.isArray(granted)
          ? granted.map((g) => g.topic).join(", ")
          : topicsToSubscribe.join(", ");
        addActivityLog("mqtt", "monitoring.logMqttSubscribed", { topics: topicNames });
      });

      renderUI();
    });

    mqttClient.on("reconnect", () => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;

      state.mqttReconnectAttempts += 1;
      state.mqttConnState = "connecting";
      state.mqttReasonKey = "monitoring.reasonReconnecting";
      state.mqttReasonParams = { count: state.mqttReconnectAttempts };

      if (state.mqttReconnectAttempts === 1 || state.mqttReconnectAttempts % 5 === 0) {
        addActivityLog("info", "monitoring.logMqttReconnectAttempt", {
          count: state.mqttReconnectAttempts
        });
      }
      renderUI();
    });

    mqttClient.on("offline", () => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;

      const wasOnline = state.mqttConnState === "online";
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonOffline";
      state.mqttReasonParams = {};
      if (wasOnline) {
        addActivityLog("warn", "monitoring.logMqttOffline");
        showToast("warn", "monitoring.toastDeviceDisconnected", {
          transportKey: "monitoring.hwTransportMqttLabel"
        });
      }
      failPendingMqttCommandOnDisconnect("monitoring.reasonDisconnectBeforeAck");
      renderUI();
    });

    mqttClient.on("close", () => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;

      const prev = state.mqttConnState;
      state.mqttConnState = "offline";
      if (state.mqttReconnectAttempts > 0) {
        state.mqttReasonKey = "monitoring.reasonClosedWaitReconnect";
        state.mqttReasonParams = { count: state.mqttReconnectAttempts };
      } else {
        state.mqttReasonKey = "monitoring.reasonClosed";
        state.mqttReasonParams = {};
      }

      if (prev === "online") {
        addActivityLog("warn", "monitoring.logMqttClosed");
      }
      failPendingMqttCommandOnDisconnect("monitoring.reasonCloseBeforeAck");
      renderUI();
    });

    mqttClient.on("error", (err) => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;

      const errMsg = err && err.message ? err.message : "MQTT connection error";
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonConnectError";
      state.mqttReasonParams = { err: errMsg };
      logMqttErrorThrottled(errMsg);
      failPendingMqttCommandOnDisconnect(null, errMsg);
      renderUI();
    });

    mqttClient.on("message", (topic, payload) => {
      if (token !== mqttClientToken || state.mode !== "mqtt") return;
      handleMqttMessage(topic, payload);
    });
  }

  /* ------------------------------------------------------------------------
     Movement Configuration (0°–90° + Target Cycle) Validation
     ------------------------------------------------------------------------ */
  function setInvalidFieldHighlight(minBad, maxBad, cycBad) {
    if (el.minAngleInput) el.minAngleInput.classList.toggle("is-invalid", Boolean(minBad));
    if (el.maxAngleInput) el.maxAngleInput.classList.toggle("is-invalid", Boolean(maxBad));
    if (el.targetCycleInput) el.targetCycleInput.classList.toggle("is-invalid", Boolean(cycBad));
  }

  function validateMovementInputs() {
    const minRaw = el.minAngleInput ? el.minAngleInput.value.trim() : "";
    const maxRaw = el.maxAngleInput ? el.maxAngleInput.value.trim() : "";
    const cycRaw = el.targetCycleInput ? el.targetCycleInput.value.trim() : "";

    const minVal = parseFiniteNumber(minRaw);
    const maxVal = parseFiniteNumber(maxRaw);
    const cycVal = parseFiniteNumber(cycRaw);

    if (minVal === null || minVal < MIN_KNEE_ANGLE || minVal > MAX_SCALE_ANGLE) {
      return {
        ok: false,
        key: "monitoring.errMinInvalid",
        params: {},
        fields: { minBad: true, maxBad: false, cycBad: false }
      };
    }

    if (maxVal === null || maxVal < MIN_KNEE_ANGLE || maxVal > MAX_SCALE_ANGLE) {
      return {
        ok: false,
        key: "monitoring.errMaxInvalid",
        params: {},
        fields: { minBad: false, maxBad: true, cycBad: false }
      };
    }

    if (minVal >= maxVal) {
      return {
        ok: false,
        key: "monitoring.errMinGreaterThanMax",
        params: { min: minVal, max: maxVal },
        fields: { minBad: true, maxBad: true, cycBad: false }
      };
    }

    if (cycVal === null || !Number.isInteger(cycVal) || cycVal < 1 || cycVal > CPM_MAX_CYCLES) {
      return {
        ok: false,
        key: "monitoring.errCpmCyclesInvalid",
        params: {},
        fields: { minBad: false, maxBad: false, cycBad: true }
      };
    }

    const flexPause = el.simFlexPauseInput
      ? parseStrictIntInRange(el.simFlexPauseInput.value, 0, CPM_MAX_PAUSE_SEC)
      : state.simFlexPauseSec;
    const extPause = el.simExtPauseInput
      ? parseStrictIntInRange(el.simExtPauseInput.value, 0, CPM_MAX_PAUSE_SEC)
      : state.simExtPauseSec;
    if (flexPause === null || extPause === null) {
      return {
        ok: false,
        key: "monitoring.errCpmPauseInvalid",
        params: {},
        fields: { minBad: false, maxBad: false, cycBad: false }
      };
    }

    const durMin = el.simDurationMinInput
      ? parseStrictIntInRange(el.simDurationMinInput.value, 0, 60)
      : state.simDurationMin;
    if (durMin === null) {
      return {
        ok: false,
        key: "monitoring.errCpmDurationInvalid",
        params: {},
        fields: { minBad: false, maxBad: false, cycBad: false }
      };
    }

    return {
      ok: true,
      minAngle: Math.round(minVal * 10) / 10,
      maxAngle: Math.round(maxVal * 10) / 10,
      targetCycles: cycVal,
      flexPause,
      extPause,
      durationMin: durMin
    };
  }

  function applyMovementConfig() {
    const res = validateMovementInputs();
    if (!res.ok) {
      state.movementConfigErr = { key: res.key, params: res.params };
      setInvalidFieldHighlight(res.fields.minBad, res.fields.maxBad, res.fields.cycBad);
      flashControlFeedback(el.applyMovementConfigBtn, "error", 1100);
      showToast("warn", "monitoring.toastConfigInvalid");
      renderMovementConfigPanel();
      return false;
    }

    state.movementConfigErr = null;
    setInvalidFieldHighlight(false, false, false);

    state.minAngle = res.minAngle;
    state.maxAngle = res.maxAngle;
    state.targetMaxAngle = res.maxAngle;
    state.targetCycles = res.targetCycles;
    state.simFlexPauseSec = res.flexPause;
    state.simExtPauseSec = res.extPause;
    state.simDurationMin = res.durationMin;

    if (state.mode === "simulation") {
      state.currentAngle = state.hasStartedOnce
        ? calculateSimulatedAngle(state.cycleProgress)
        : clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
    }

    addActivityLog("info", "monitoring.logConfigApplied", {
      min: state.minAngle,
      max: state.maxAngle,
      cycles: state.targetCycles
    });

    renderUI();
    drawChart();
    flashControlFeedback(el.applyMovementConfigBtn, "ok", 1200);
    flashUpdated(el.movementConfigSummary);
    showToast("ok", "monitoring.toastConfigApplied", {
      min: state.minAngle,
      max: state.maxAngle,
      cycles: state.targetCycles
    });
    return true;
  }

  /* ------------------------------------------------------------------------
     Local ESP32 HTTP AP Client (pkeloroo(1).ino: /data, /toggle, /calibrate)
     ------------------------------------------------------------------------ */
  function normalizeHttpUrl(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
    } catch (_err) {
      return "";
    }
  }

  function isMixedContentBlocked(url) {
    return window.location.protocol === "https:" && /^http:\/\//i.test(String(url || ""));
  }

  function clearLocalHttpPollTimer() {
    if (state.localHttpPollTimer !== null) {
      window.clearTimeout(state.localHttpPollTimer);
      state.localHttpPollTimer = null;
    }
  }

  function disconnectLocalHttp(quiet) {
    clearLocalHttpPollTimer();
    if (localHttpAbortController) {
      try {
        localHttpAbortController.abort();
      } catch (_err) {
        // Ignore abort errors
      }
      localHttpAbortController = null;
    }
    state.localHttpToken += 1;
    state.localHttpInFlight = false;
    state.localHttpPendingAction = null;
    const wasOnline = state.localHttpConnState === "online";
    state.localHttpConnState = "offline";
    state.localHttpReasonKey = "monitoring.localHttpReasonOffline";
    state.localHttpReasonParams = {};
    state.localHttpMonitoring = null;
    state.localHttpSensor = null;
    state.localHttpMagnet = null;
    state.localHttpAngleValid = null;
    state.localHttpCalibrated = null;
    state.localHttpMagnetStatus = null;
    state.localHttpMagnetWeak = false;
    state.localHttpMagnetStrong = false;
    state.localHttpAngle = null;
    state.localHttpDurationSec = null;
    state.localHttpTherapyMode = "none";
    state.localHttpTherapyStatus = "IDLE";
    state.localHttpDirection = "NONE";
    state.localHttpMinAngle = null;
    state.localHttpMaxAngle = null;
    state.localHttpCompletedCycles = null;
    state.localHttpTargetCycles = null;
    state.localHttpCompletedSteps = null;
    state.localHttpTotalSteps = null;
    state.localHttpSoftStartDeg = null;
    state.localHttpSoftEndDeg = null;
    state.localHttpSoftStepDeg = null;
    state.localHttpSoftPauseSec = null;
    state.localHttpSpeedPct = HW_SPEED_DEFAULT_PCT;
    state.localHttpElapsedSec = null;
    state.localHttpRemainingSec = null;
    resetTelemetryVelocity();
    if (!quiet && wasOnline) {
      addActivityLog("info", "monitoring.logHttpDisconnected");
    }
  }

  function scheduleLocalHttpPoll() {
    clearLocalHttpPollTimer();
    if (state.mode !== "mqtt" || state.hwTransport !== "local_http") return;
    if (state.localHttpConnState === "offline") return;
    const token = state.localHttpToken;
    state.localHttpPollTimer = window.setTimeout(() => {
      if (token !== state.localHttpToken) return;
      pollLocalHttpData(false);
    }, LOCAL_HTTP_POLL_MS);
  }

  async function pollLocalHttpData(explicitAction) {
    if (state.mode !== "mqtt" || state.hwTransport !== "local_http") return false;
    if (state.localHttpInFlight && !explicitAction) return false;

    const token = state.localHttpToken;
    const baseUrl = state.localHttpUrl;
    if (!baseUrl) return false;

    state.localHttpInFlight = true;
    const controller = new AbortController();
    localHttpAbortController = controller;
    const timerId = window.setTimeout(() => controller.abort(), LOCAL_HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(`${baseUrl}/data`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (token !== state.localHttpToken || state.mode !== "mqtt" || state.hwTransport !== "local_http") {
        return false;
      }

      if (
        typeof data !== "object" ||
        data === null ||
        typeof data.monitoring !== "boolean" ||
        typeof data.sensor !== "boolean" ||
        typeof data.magnet !== "boolean"
      ) {
        throw new Error("Invalid /data JSON payload");
      }

      const magnetStatusRaw =
        typeof data.magnet_status === "string" && data.magnet_status.trim()
          ? data.magnet_status.trim()
          : null;
      const magnetWeakFlag = data.magnet_too_weak === true;
      const magnetStrongFlag = data.magnet_too_strong === true;
      const angleValidFlag = typeof data.angle_valid === "boolean" ? data.angle_valid : true;
      const calibratedFlag = typeof data.calibrated === "boolean" ? data.calibrated : null;

      const resolvedCondition = classifyAs5600Condition({
        sensorOk: data.sensor === true,
        magnetOk: data.magnet === true,
        weakFlag: magnetWeakFlag,
        strongFlag: magnetStrongFlag,
        angleValidFlag,
        magnetStatus: magnetStatusRaw,
        sensorStatus: typeof data.sensor_status === "string" ? data.sensor_status : ""
      });
      const isReadingValid = resolvedCondition === "ok" || resolvedCondition === "too_weak";

      let parsedAngle = null;
      if (isReadingValid) {
        parsedAngle = parseFiniteNumber(data.angle);
        if (parsedAngle === null || parsedAngle < MIN_TELEMETRY_ANGLE || parsedAngle > MAX_TELEMETRY_ANGLE) {
          throw new Error("Invalid angle in /data");
        }
      } else if (data.angle !== null && data.angle !== undefined) {
        const rawSentinel = parseFiniteNumber(data.angle);
        if (rawSentinel === null) {
          throw new Error("Invalid angle in /data");
        }
      }

      const prevMonitoring = state.localHttpMonitoring;
      const wasConnected = state.localHttpConnState === "online";

      state.localHttpConnState = "online";
      state.localHttpReasonKey = "monitoring.localHttpReasonOnline";
      state.localHttpReasonParams = { url: baseUrl };
      state.localHttpMonitoring = data.monitoring;
      state.localHttpSensor = data.sensor;
      state.localHttpMagnet = Boolean(data.magnet) && !magnetStrongFlag && resolvedCondition !== "too_strong" && resolvedCondition !== "missing";
      state.localHttpAngleValid = isReadingValid;
      state.localHttpCalibrated = calibratedFlag;
      state.localHttpMagnetStatus = magnetStatusRaw;
      state.localHttpMotorState = normalizeMotorState(data.motor_state);
      state.localHttpMotorActive = data.motor_active === true;
      state.localHttpTargetAngle =
        data.target_angle === null || data.target_angle === undefined
          ? null
          : parseFiniteNumber(data.target_angle);
      state.localHttpMagnetWeak = magnetWeakFlag || resolvedCondition === "too_weak";
      state.localHttpMagnetStrong = magnetStrongFlag || resolvedCondition === "too_strong";
      state.localHttpAngle = isReadingValid ? parsedAngle : null;

      if (typeof data.therapy_mode === "string") {
        state.localHttpTherapyMode = data.therapy_mode.trim().toLowerCase();
      }
      if (typeof data.therapy_status === "string" && data.therapy_status.trim()) {
        state.localHttpTherapyStatus = data.therapy_status.trim().toUpperCase();
      } else {
        state.localHttpTherapyStatus = state.localHttpMotorActive ? "RUNNING" : data.monitoring ? "READY" : "IDLE";
      }
      if (typeof data.direction === "string" && data.direction.trim()) {
        state.localHttpDirection = data.direction.trim().toUpperCase();
      }
      const lMin = parseFiniteNumber(data.min_angle);
      if (lMin !== null) state.localHttpMinAngle = lMin;
      const lMax = parseFiniteNumber(data.max_angle);
      if (lMax !== null) state.localHttpMaxAngle = lMax;
      const lDone = parseFiniteNumber(data.completed_cycles);
      if (lDone !== null && lDone >= 0) state.localHttpCompletedCycles = Math.floor(lDone);
      const lTgt = parseFiniteNumber(data.target_cycles);
      if (lTgt !== null && lTgt >= 0) state.localHttpTargetCycles = Math.floor(lTgt);
      const lSpd = parseFiniteNumber(data.speed_pct);
      if (lSpd !== null && lSpd >= HW_SPEED_MIN_PCT && lSpd <= HW_SPEED_MAX_PCT) {
        state.localHttpSpeedPct = Math.round(lSpd);
      }
      const lElapsed = parseFiniteNumber(data.elapsed_sec);
      state.localHttpElapsedSec = lElapsed !== null && lElapsed >= 0 ? Math.floor(lElapsed) : null;
      const lRem = parseFiniteNumber(data.remaining_sec);
      state.localHttpRemainingSec = lRem !== null && lRem >= 0 ? Math.floor(lRem) : null;
      const lSoftS = parseFiniteNumber(data.start_angle);
      if (lSoftS !== null) state.localHttpSoftStartDeg = Math.round(lSoftS);
      const lSoftE = parseFiniteNumber(data.end_angle);
      if (lSoftE !== null) state.localHttpSoftEndDeg = Math.round(lSoftE);
      const lSoftStep = parseFiniteNumber(data.step_angle);
      if (lSoftStep !== null) state.localHttpSoftStepDeg = Math.round(lSoftStep);
      const lSoftP = parseFiniteNumber(data.pause_sec);
      if (lSoftP !== null) state.localHttpSoftPauseSec = Math.round(lSoftP);
      const lCompSt = parseFiniteNumber(data.completed_steps);
      if (lCompSt !== null && lCompSt >= 0) state.localHttpCompletedSteps = Math.floor(lCompSt);
      const lTotSt = parseFiniteNumber(data.total_steps);
      if (lTotSt !== null && lTotSt >= 0) state.localHttpTotalSteps = Math.floor(lTotSt);

      const parsedDuration = parseFiniteNumber(data.duration);
      state.localHttpDurationSec =
        parsedDuration !== null && parsedDuration >= 0 ? parsedDuration : null;
      state.localHttpLastAt = new Date();

      const clinicalLocalAngle = isReadingValid && parsedAngle !== null ? hwToClinical(parsedAngle) : null;
      if (isReadingValid && state.localHttpMonitoring === true && clinicalLocalAngle !== null) {
        updateTelemetryVelocity(clinicalLocalAngle, Date.now());
      } else {
        resetTelemetryVelocity();
      }

      syncHwSessionHistoryTransition(state.localHttpTherapyStatus, {
        sourceKey: "monitoring.sourceHttpLabel",
        therapyMode: state.localHttpTherapyMode,
        minAngle: state.localHttpMinAngle,
        maxAngle: state.localHttpMaxAngle,
        targetAngle: state.localHttpTargetAngle,
        completedCycles: state.localHttpCompletedCycles,
        targetCycles: state.localHttpTargetCycles,
        softStartAngle: state.localHttpSoftStartDeg,
        softEndAngle: state.localHttpSoftEndDeg,
        completedSteps: state.localHttpCompletedSteps,
        totalSteps: state.localHttpTotalSteps,
        speedPct: state.localHttpSpeedPct,
        elapsedSec: state.localHttpElapsedSec !== null ? state.localHttpElapsedSec : state.localHttpDurationSec
      });

      if (!wasConnected) {
        state.localHttpAlert = null;
        addActivityLog("mqtt", "monitoring.logHttpConnected", { url: baseUrl });
        showToast("ok", "monitoring.toastDeviceConnected", {
          transportKey: "monitoring.hwTransportHttpLabel"
        });
      } else if (prevMonitoring !== null && prevMonitoring !== data.monitoring && !state.localHttpPendingAction) {
        // Synced external change from physical GPIO18 button
        addActivityLog("info", "monitoring.logGpio18Sync", {
          state: data.monitoring ? "ON" : "OFF"
        });
      }

      // Only record real active sensor samples when Monitoring ON & reading valid (clinical 0-90 deg scale)
      if (data.monitoring && isReadingValid && clinicalLocalAngle !== null) {
        const nowDate = state.localHttpLastAt;
        if (state.mqttSamples.length === 0) {
          state.localHttpSessionStartMs = nowDate.getTime();
        }
        const tMs = Math.max(0, nowDate.getTime() - (state.localHttpSessionStartMs || nowDate.getTime()));
        const clockLabel = formatClock(nowDate);
        state.mqttSamples.push({
          tMs,
          angle: Number(clinicalLocalAngle.toFixed(1)),
          clockLabel
        });
        recordHardwareSample({
          timestampIso: nowDate.toISOString(),
          clockLabel,
          tMs,
          angle: clinicalLocalAngle,
          hwAngle: parsedAngle,
          targetAngle: state.localHttpTargetAngle,
          therapyMode: state.localHttpTherapyMode,
          therapyStatus: state.localHttpTherapyStatus,
          direction: state.localHttpDirection,
          completedCycles: state.localHttpCompletedCycles,
          completedSteps: state.localHttpCompletedSteps,
          motorState: state.localHttpMotorState,
          speedPct: state.localHttpSpeedPct,
          magnetStatus: state.localHttpMagnetStatus,
          monitoringStatus: "ON",
          sensorStatus: typeof data.sensor_status === "string" && data.sensor_status.trim() ? data.sensor_status.trim() : "CONNECTED",
          deviceStatus: typeof data.device_status === "string" && data.device_status.trim() ? data.device_status.trim() : "LOCAL_HTTP_AP",
          dataSource: "ESP32 Local HTTP"
        });
        const cutoff = tMs - (CHART_WINDOW_MS + 5000);
        while (state.mqttSamples.length > 0 && state.mqttSamples[0].tMs < cutoff) {
          state.mqttSamples.shift();
        }
      }

      renderUI();
      if (!state.importedHistory) {
        if (data.monitoring && isReadingValid && parsedAngle !== null) {
          triggerChartSampleAnim();
        }
        drawChart();
      }
      return true;
    } catch (err) {
      if (token !== state.localHttpToken || state.mode !== "mqtt" || state.hwTransport !== "local_http") {
        return false;
      }
      const wasHttpOnline = state.localHttpConnState === "online";
      const isTimeoutErr = err && err.name === "AbortError";
      const hasRawMsg = !isTimeoutErr && err && typeof err.message === "string" && err.message.trim() !== "";
      const errParams = isTimeoutErr
        ? { errKey: "monitoring.errTimeoutDetail", detailKey: "monitoring.errTimeoutDetail" }
        : hasRawMsg
          ? { err: err.message, detail: err.message }
          : { errKey: "monitoring.errNetworkCorsDetail", detailKey: "monitoring.errNetworkCorsDetail" };
      state.localHttpConnState = "offline";
      state.localHttpMonitoring = null;
      state.localHttpSensor = null;
      state.localHttpMagnet = null;
      state.localHttpMotorState = null;
      state.localHttpMotorActive = false;
      state.localHttpTargetAngle = null;
      state.localHttpReasonKey = "monitoring.localHttpReasonError";
      state.localHttpReasonParams = isTimeoutErr
        ? { errKey: "monitoring.errTimeoutDetail" }
        : hasRawMsg
          ? { err: err.message }
          : { errKey: "monitoring.errNetworkCorsDetail" };
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertLocalHttpConnError",
        params: { url: baseUrl, ...errParams }
      };
      addActivityLog("warn", "monitoring.logHttpError", state.localHttpReasonParams);
      if (wasHttpOnline || explicitAction) {
        showToast("error", "monitoring.toastDeviceDisconnected", {
          transportKey: "monitoring.hwTransportHttpLabel"
        });
      }
      clearLocalHttpPollTimer();
      renderUI();
      return false;
    } finally {
      window.clearTimeout(timerId);
      if (localHttpAbortController === controller) {
        localHttpAbortController = null;
      }
      state.localHttpInFlight = false;
      if (token === state.localHttpToken && state.localHttpConnState === "online") {
        scheduleLocalHttpPoll();
      }
    }
  }

  function connectLocalHttp() {
    if (state.mode !== "mqtt" || state.hwTransport !== "local_http") return;

    const rawUrl = el.localHttpUrlInput ? el.localHttpUrlInput.value : state.localHttpUrl;
    const normalized = normalizeHttpUrl(rawUrl);
    if (!normalized) {
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertLocalHttpInvalidUrl",
        params: {}
      };
      renderUI();
      return;
    }

    state.localHttpUrl = normalized;
    if (el.localHttpUrlInput) el.localHttpUrlInput.value = normalized;
    try {
      if (window.localStorage) {
        window.localStorage.setItem(LOCAL_HTTP_URL_STORAGE_KEY, normalized);
      }
    } catch (_err) {
      // Ignore storage errors
    }

    if (isMixedContentBlocked(normalized)) {
      state.localHttpConnState = "offline";
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertMixedContentBlocked",
        params: { url: normalized }
      };
      addActivityLog("warn", "monitoring.logHttpError", {
        errKey: "monitoring.errMixedContentDetail"
      });
      renderUI();
      return;
    }

    clearLocalHttpPollTimer();
    state.localHttpToken += 1;
    state.localHttpInFlight = false;
    state.localHttpConnState = "connecting";
    state.localHttpReasonKey = "monitoring.localHttpReasonConnecting";
    state.localHttpReasonParams = { url: normalized };
    state.localHttpAlert = null;
    renderUI();
    pollLocalHttpData(true);
  }

  async function handleMonitoringToggleClick() {
    if (state.mode !== "mqtt") return;
    if (state.hwTransport !== "local_http") {
      state.localHttpAlert = {
        level: "warn",
        key: state.audience === "technical" ? "monitoring.alertToggleMqttNoticeTech" : "monitoring.alertToggleMqttNoticePublic",
        params: {}
      };
      renderUI();
      return;
    }

    if (state.localHttpPendingAction) return;
    if (state.localHttpConnState !== "online") {
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertNotConnectedToggle",
        params: {}
      };
      renderUI();
      return;
    }

    const baseUrl = state.localHttpUrl;
    if (isMixedContentBlocked(baseUrl)) {
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertMixedContentBlocked",
        params: { url: baseUrl }
      };
      renderUI();
      return;
    }

    state.localHttpPendingAction = "toggle";
    state.localHttpAlert = {
      level: "info",
      key: "monitoring.alertToggleSending",
      params: {}
    };
    renderUI();

    const controller = new AbortController();
    const timerId = window.setTimeout(() => controller.abort(), LOCAL_HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(`${baseUrl}/toggle`, {
        method: "POST",
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const verified = await pollLocalHttpData(true);
      if (!verified) {
        throw new Error("GET /data verification failed");
      }
      const nowOn = state.localHttpMonitoring === true;
      state.localHttpAlert = {
        level: "ok",
        key: nowOn ? "monitoring.alertToggleConfirmedOn" : "monitoring.alertToggleConfirmedOff",
        params: {}
      };
      flashControlFeedback(el.monitoringToggleBtn, "ok", 1000);
      addActivityLog("mqtt", "monitoring.logToggleCmdOk", { state: nowOn ? "ON" : "OFF" });
    } catch (err) {
      const isTimeoutErr = err && err.name === "AbortError";
      const hasRawMsg = !isTimeoutErr && err && typeof err.message === "string" && err.message.trim() !== "";
      const errParams = isTimeoutErr
        ? { detailKey: "monitoring.errTimeoutDetail" }
        : hasRawMsg
          ? { detail: err.message }
          : { detailKey: "monitoring.errNetworkDetail" };
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertToggleFailed",
        params: errParams
      };
      flashControlFeedback(el.monitoringToggleBtn, "error", 1200);
      addActivityLog("warn", "monitoring.alertToggleFailed", errParams);
    } finally {
      window.clearTimeout(timerId);
      state.localHttpPendingAction = null;
      renderUI();
    }
  }

  async function handleCalibrateZeroClick() {
    if (state.mode !== "mqtt") return;
    if (state.hwTransport !== "local_http") {
      state.localHttpAlert = {
        level: "warn",
        key: state.audience === "technical" ? "monitoring.alertCalibrateMqttNoticeTech" : "monitoring.alertCalibrateMqttNoticePublic",
        params: {}
      };
      renderUI();
      return;
    }

    if (state.localHttpPendingAction) return;
    if (state.localHttpConnState !== "online") {
      disarmConfirmButton(el.calibrateZeroBtn, "monitoring.calibrateZeroBtn");
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertCalibrateNotConnected",
        params: {}
      };
      renderUI();
      return;
    }

    const confirmed = armConfirmButton(
      el.calibrateZeroBtn,
      "monitoring.calibrateZeroBtn",
      "monitoring.calibrateConfirmBtn"
    );
    if (!confirmed) return;

    const baseUrl = state.localHttpUrl;
    state.localHttpPendingAction = "calibrate";
    renderUI();

    const controller = new AbortController();
    const timerId = window.setTimeout(() => controller.abort(), LOCAL_HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(`${baseUrl}/calibrate`, {
        method: "POST",
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const result = await response.json();
      if (result && result.success === true) {
        state.mqttSamples = [];
        state.localHttpAlert = {
          level: "ok",
          key: "monitoring.alertCalibrateSuccess",
          params: {}
        };
        flashControlFeedback(el.calibrateZeroBtn, "ok", 1200);
        addActivityLog("reset", "monitoring.logCalibrateOk");
        showToast("ok", "monitoring.toastCalibrateOk");
        await pollLocalHttpData(true);
      } else {
        state.localHttpAlert = {
          level: "warn",
          key: "monitoring.alertCalibrateRejected",
          params: {}
        };
        flashControlFeedback(el.calibrateZeroBtn, "warn", 1200);
        addActivityLog("warn", "monitoring.logCalibrateRejected");
        showToast("warn", "monitoring.toastCalibrateErr");
      }
    } catch (err) {
      const isTimeoutErr = err && err.name === "AbortError";
      const hasRawMsg = !isTimeoutErr && err && typeof err.message === "string" && err.message.trim() !== "";
      const errParams = isTimeoutErr
        ? { detailKey: "monitoring.errTimeoutDetail" }
        : hasRawMsg
          ? { detail: err.message }
          : { detailKey: "monitoring.errNetworkDetail" };
      state.localHttpAlert = {
        level: "error",
        key: "monitoring.alertCalibrateFailed",
        params: errParams
      };
      flashControlFeedback(el.calibrateZeroBtn, "error", 1200);
      addActivityLog("warn", "monitoring.alertCalibrateFailed", errParams);
      showToast("error", "monitoring.toastCalibrateErr");
    } finally {
      window.clearTimeout(timerId);
      state.localHttpPendingAction = null;
      renderUI();
      drawChart();
    }
  }

  async function sendLocalHttpCommand(cmdType) {
    if (state.mode !== "mqtt" || state.hwTransport !== "local_http" || state.audience !== "technical") return;
    if (
      cmdType !== "START" &&
      cmdType !== "PAUSE" &&
      cmdType !== "RESUME" &&
      cmdType !== "STOP" &&
      cmdType !== "RESET_POSITION"
    ) {
      return;
    }
    if (state.localHttpConnState !== "online" || state.localHttpPendingAction !== null) return;

    const built = buildValidatedHwCommandPayload(cmdType);
    if (!built.ok) {
      state.hwTargetErr = { key: built.key, params: built.params || {} };
      addActivityLog("warn", built.key, built.params || {});
      renderUI();
      return;
    }
    state.hwTargetErr = null;

    const baseUrl = state.localHttpUrl;
    if (!baseUrl) return;
    state.localHttpPendingAction = "command";
    renderUI();

    const controller = new AbortController();
    const timerId = window.setTimeout(() => controller.abort(), COMMAND_HTTP_TIMEOUT_MS);
    try {
      const response = await fetch(`${baseUrl}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.payload),
        signal: controller.signal
      });
      const respData = await response.json().catch(() => null);
      const statusText = respData && typeof respData.status === "string" ? respData.status.toLowerCase() : "";
      const msgText = respData && typeof respData.message === "string" ? respData.message : "";
      if (!response.ok || statusText === "rejected" || statusText === "error") {
        addActivityLog("warn", "monitoring.ackRejectedWithMsg", {
          cmd: cmdType,
          msg: msgText || `HTTP ${response.status}`
        });
        showToast("warn", "monitoring.toastConfigInvalid");
      } else {
        addActivityLog("ack", "monitoring.logAckAccepted", {
          cmd: cmdType,
          detail: msgText || undefined,
          detailKey: msgText ? undefined : "monitoring.logAckAcceptedDefault"
        });
      }
      state.localHttpPendingAction = null;
      await pollLocalHttpData(true);
    } catch (err) {
      addActivityLog("warn", "monitoring.cmdFailHttp", {
        cmd: cmdType,
        detail: err && err.message ? err.message : "HTTP error"
      });
    } finally {
      window.clearTimeout(timerId);
      state.localHttpPendingAction = null;
      renderUI();
      drawChart();
    }
  }

  function switchHwTransport(nextTransport) {
    if (nextTransport !== "mqtt" && nextTransport !== "local_http") return;
    if (state.hwTransport === nextTransport) return;

    state.hwTransport = nextTransport;
    state.localHttpAlert = null;
    try {
      if (window.localStorage) {
        window.localStorage.setItem(HW_TRANSPORT_STORAGE_KEY, nextTransport);
      }
    } catch (_err) {
      // Ignore storage errors
    }

    cancelChartAnim();
    hideChartTooltipElement();
    if (nextTransport === "local_http") {
      disconnectMqttClient();
      resetMqttViewState();
      addActivityLog("info", "monitoring.logTransportChanged", {
        channelKey: "monitoring.hwTransportHttpLabel"
      });
      renderUI();
      drawChart();
    } else {
      disconnectLocalHttp(true);
      resetMqttViewState();
      addActivityLog("info", "monitoring.logTransportChanged", {
        channelKey: "monitoring.hwTransportMqttLabel"
      });
      renderUI();
      drawChart();
      if (state.mode === "mqtt") {
        connectMqttClient();
      }
    }
  }

  /* ------------------------------------------------------------------------
     Hardware Mode CSV Export & Read-Only Historical Import
     ------------------------------------------------------------------------ */
  function escapeCsvCell(val) {
    let text = String(val === null || val === undefined ? "" : val);
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    if (/[",\n\r]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function exportHardwareCsv() {
    if (state.mode !== "mqtt") return;
    if (state.hwRecordedSamples.length === 0) {
      state.dataMgmtMsg = {
        level: "warn",
        key: "monitoring.exportNoDataWarn",
        params: {}
      };
      flashControlFeedback(el.exportCsvBtn, "warn", 1100);
      showToast("warn", "monitoring.toastCsvExportEmpty");
      renderUI();
      return;
    }

    const header = [
      "timestamp",
      "angle_deg",
      "hw_angle_deg",
      "target_angle_deg",
      "therapy_mode",
      "therapy_status",
      "direction",
      "completed_cycles",
      "completed_steps",
      "motor_state",
      "speed_pct",
      "magnet_status",
      "monitoring_status",
      "sensor_status",
      "device_status",
      "data_source"
    ].join(",");
    const lines = [header];
    state.hwRecordedSamples.forEach((row) => {
      lines.push(
        [
          escapeCsvCell(row.timestampIso),
          escapeCsvCell(row.angle.toFixed(2)),
          escapeCsvCell(row.hwAngle !== null && row.hwAngle !== undefined ? row.hwAngle.toFixed(2) : ""),
          escapeCsvCell(row.targetAngle !== null && row.targetAngle !== undefined ? row.targetAngle.toFixed(1) : ""),
          escapeCsvCell(row.therapyMode || ""),
          escapeCsvCell(row.therapyStatus || ""),
          escapeCsvCell(row.direction || ""),
          escapeCsvCell(row.completedCycles !== null && row.completedCycles !== undefined ? row.completedCycles : ""),
          escapeCsvCell(row.completedSteps !== null && row.completedSteps !== undefined ? row.completedSteps : ""),
          escapeCsvCell(row.motorState || ""),
          escapeCsvCell(row.speedPct !== null && row.speedPct !== undefined ? row.speedPct : ""),
          escapeCsvCell(row.magnetStatus || ""),
          escapeCsvCell(row.monitoringStatus),
          escapeCsvCell(row.sensorStatus),
          escapeCsvCell(row.deviceStatus),
          escapeCsvCell(row.dataSource)
        ].join(",")
      );
    });

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const fileName = `knee-cpm-hardware-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.csv`;

    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    state.dataMgmtMsg = {
      level: "ok",
      key: "monitoring.exportSuccess",
      params: { count: state.hwRecordedSamples.length }
    };
    flashControlFeedback(el.exportCsvBtn, "ok", 1200);
    addActivityLog("info", "monitoring.logCsvExported", {
      count: state.hwRecordedSamples.length,
      file: fileName
    });
    showToast("ok", "monitoring.toastCsvExportOk", {
      count: state.hwRecordedSamples.length,
      file: fileName
    });
    renderUI();
  }

  function parseCsvRow(line) {
    const out = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        out.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  }

  function parseAndValidateCsv(rawText, fileName) {
    const cleaned = String(rawText || "").replace(/^\uFEFF/, "");
    const rawLines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (rawLines.length < 2) {
      return { ok: false, key: "monitoring.importEmptyErr", params: {} };
    }
    if (rawLines.length - 1 > MAX_CSV_DATA_ROWS) {
      return { ok: false, key: "monitoring.importRowCapErr", params: {} };
    }

    const headers = parseCsvRow(rawLines[0]).map((h) => h.toLowerCase());
    const tsIdx = headers.indexOf("timestamp");
    const angleIdx =
      headers.indexOf("angle_deg") !== -1 ? headers.indexOf("angle_deg") : headers.indexOf("angle");

    if (tsIdx === -1 || angleIdx === -1) {
      return { ok: false, key: "monitoring.importMissingColErr", params: {} };
    }

    const parsedRows = [];
    let minAngle = Infinity;
    let maxAngle = -Infinity;
    let firstTsMs = null;

    for (let i = 1; i < rawLines.length; i += 1) {
      const cols = parseCsvRow(rawLines[i]);
      const tsRaw = cols[tsIdx] || "";
      const tsMs = Date.parse(tsRaw);
      if (!tsRaw || !Number.isFinite(tsMs)) {
        return {
          ok: false,
          key: "monitoring.importInvalidRowErr",
          params: {
            row: i + 1,
            detailKey: "monitoring.importInvalidTsDetail"
          }
        };
      }

      const angleRaw = cols[angleIdx];
      const angleNum = parseFiniteNumber(angleRaw);
      if (angleNum === null || angleNum < MIN_TELEMETRY_ANGLE || angleNum > MAX_TELEMETRY_ANGLE) {
        return {
          ok: false,
          key: "monitoring.importInvalidRowErr",
          params: {
            row: i + 1,
            detailKey: "monitoring.importInvalidAngleDetail"
          }
        };
      }

      if (firstTsMs === null) {
        firstTsMs = tsMs;
      }
      const d = new Date(tsMs);
      minAngle = Math.min(minAngle, angleNum);
      maxAngle = Math.max(maxAngle, angleNum);
      parsedRows.push({
        tMs: Math.max(0, tsMs - firstTsMs),
        angle: Number(angleNum.toFixed(1)),
        clockLabel: formatClock(d)
      });
    }

    if (parsedRows.length === 0) {
      return { ok: false, key: "monitoring.importEmptyErr", params: {} };
    }

    const spanSec = Math.max(0, Math.round(parsedRows[parsedRows.length - 1].tMs / 1000));
    return {
      ok: true,
      history: {
        fileName: fileName || "imported.csv",
        rows: parsedRows,
        minAngle,
        maxAngle,
        durationSec: spanSec
      }
    };
  }

  function importHardwareCsvFile(file) {
    if (state.mode !== "mqtt" || !file) return;
    if (typeof file.size === "number" && file.size > MAX_CSV_FILE_BYTES) {
      state.dataMgmtMsg = {
        level: "error",
        key: "monitoring.importTooLargeErr",
        params: {}
      };
      flashControlFeedback(el.importCsvBtn, "error", 1200);
      showToast("error", "monitoring.toastCsvImportErr");
      renderUI();
      return;
    }

    const token = ++csvImportToken;
    const reader = new FileReader();
    reader.onload = () => {
      if (token !== csvImportToken || state.mode !== "mqtt") return;
      const res = parseAndValidateCsv(String(reader.result || ""), file.name);
      if (!res.ok) {
        const resolvedParams = { ...(res.params || {}) };
        if (resolvedParams.detailKey) {
          resolvedParams.detail = tr(resolvedParams.detailKey);
          delete resolvedParams.detailKey;
        }
        state.dataMgmtMsg = {
          level: "error",
          key: res.key,
          params: resolvedParams
        };
        flashControlFeedback(el.importCsvBtn, "error", 1200);
        showToast("error", "monitoring.toastCsvImportErr");
        renderUI();
        return;
      }

      state.importedHistory = res.history;
      state.hoverSampleIndex = null;
      state.selectedSampleIndex = null;
      hideChartTooltipElement();
      state.dataMgmtMsg = null;
      addActivityLog("info", "monitoring.logCsvImported", {
        count: res.history.rows.length,
        file: res.history.fileName
      });
      flashControlFeedback(el.importCsvBtn, "ok", 1200);
      showToast("ok", "monitoring.toastCsvImportOk", {
        count: res.history.rows.length,
        file: res.history.fileName
      });
      renderUI();
      triggerChartRevealAnim();
      drawChart();
    };
    reader.onerror = () => {
      if (token !== csvImportToken || state.mode !== "mqtt") return;
      state.dataMgmtMsg = {
        level: "error",
        key: "monitoring.importReadErr",
        params: {}
      };
      flashControlFeedback(el.importCsvBtn, "error", 1200);
      showToast("error", "monitoring.toastCsvImportErr");
      renderUI();
    };
    reader.readAsText(file);
  }

  function exitImportedHistoryView() {
    if (!state.importedHistory) return;
    state.importedHistory = null;
    state.hoverSampleIndex = null;
    state.selectedSampleIndex = null;
    hideChartTooltipElement();
    addActivityLog("info", "monitoring.logImportExited");
    renderUI();
    drawChart();
  }

  /* ------------------------------------------------------------------------
     Mode Switching (SIMULATION MODE <-> HARDWARE MODE)
     ------------------------------------------------------------------------ */
  function resetMqttViewState() {
    clearMqttCommandTimer();
    state.mqttConnState = "offline";
    state.mqttReasonKey = "monitoring.reasonNotConnected";
    state.mqttReasonParams = {};
    state.mqttReconnectAttempts = 0;
    state.mqttHasTelemetry = false;
    state.mqttAngle = null;
    state.mqttPrevAngle = null;
    state.mqttCycles = null;
    state.mqttDurationSec = null;
    state.mqttSensorStatus = null;
    state.mqttDeviceStatus = null;
    state.mqttMagnetStatus = null;
    state.mqttMagnetTooWeak = false;
    state.mqttMagnetTooStrong = false;
    state.mqttMotorState = null;
    state.mqttTargetAngle = null;
    state.mqttMonitoring = null;
    state.mqttCalibrated = null;
    state.mqttAngleValid = null;
    state.mqttTherapyMode = "none";
    state.mqttTherapyStatus = "IDLE";
    state.mqttDirection = "NONE";
    state.mqttMinAngle = null;
    state.mqttMaxAngle = null;
    state.mqttTargetCycles = null;
    state.mqttCompletedSteps = null;
    state.mqttTotalSteps = null;
    state.mqttSoftStartDeg = null;
    state.mqttSoftEndDeg = null;
    state.mqttSoftStepDeg = null;
    state.mqttSoftPauseSec = null;
    state.mqttRemainingSec = null;
    state.mqttLastTelemetryAt = null;
    state.mqttSessionStartMs = Date.now();
    state.mqttSamples = [];
    state.hoverSampleIndex = null;
    resetTelemetryVelocity();

    state.mqttCmd.status = "idle";
    state.mqttCmd.pendingCommand = null;
    state.mqttCmd.lastCommand = null;
    state.mqttCmd.msgKey = "monitoring.cmdIdleConnectHint";
    state.mqttCmd.msgParams = {};
    state.mqttCmd.updatedAt = null;
    state.mqttCmd.attemptSeq += 1;
  }

  function resetSimulationStateQuiet() {
    stopSimulationLoopOnly();
    state.hasStartedOnce = false;
    state.simPhase = "idle";
    state.simStrokeElapsedMs = 0;
    state.simDwellElapsedMs = 0;
    state.simSessionRecorded = false;
    state.cycleProgress = 0;
    state.currentAngle = 0;
    state.cycles = 0;
    state.activeElapsedMs = 0;
    state.simLastUpdatedAt = null;
    state.sampleAccumulatorMs = 0;
    state.samples = [];
    state.hoverSampleIndex = null;
    state.selectedSampleIndex = null;
  }

  function switchMode(nextMode) {
    if (nextMode !== "simulation" && nextMode !== "mqtt") return;
    if (state.mode === nextMode) return;

    cancelChartAnim();
    hideChartTooltipElement();
    disarmAllConfirmations();

    if (nextMode === "mqtt") {
      stopSimulationLoopOnly();
      state.hoverSampleIndex = null;
      state.selectedSampleIndex = null;
      resetMqttViewState();
      state.localHttpAlert = null;
      state.dataMgmtMsg = null;
      state.mode = "mqtt";
      addActivityLog("info", "monitoring.logModeToMqtt");
      renderUI();
      drawChart();
      if (state.hwTransport === "mqtt") {
        connectMqttClient();
      }
    } else {
      disconnectMqttClient();
      disconnectLocalHttp(true);
      resetMqttViewState();
      state.hoverSampleIndex = null;
      state.selectedSampleIndex = null;
      state.importedHistory = null;
      state.localHttpAlert = null;
      state.dataMgmtMsg = null;
      state.mode = "simulation";
      addActivityLog("info", "monitoring.logModeToSim");
      renderUI();
      drawChart();
    }
  }

  /* ------------------------------------------------------------------------
     Initialization
     ------------------------------------------------------------------------ */
  function init() {
    // Sync audience button UI states on boot
    document.body.setAttribute("data-audience", state.audience);
    if (el.audiencePublicBtn && el.audienceTechBtn) {
      el.audiencePublicBtn.classList.toggle("is-active", state.audience === "public");
      el.audiencePublicBtn.setAttribute("aria-pressed", String(state.audience === "public"));
      el.audienceTechBtn.classList.toggle("is-active", state.audience === "technical");
      el.audienceTechBtn.setAttribute("aria-pressed", String(state.audience === "technical"));
      el.audiencePublicBtn.addEventListener("click", () => setAudience("public"));
      el.audienceTechBtn.addEventListener("click", () => setAudience("technical"));
    }

    // Sync language button UI states on boot
    if (el.langIdBtn && el.langEnBtn) {
      el.langIdBtn.classList.toggle("is-active", state.lang === "id");
      el.langIdBtn.setAttribute("aria-pressed", String(state.lang === "id"));
      el.langEnBtn.classList.toggle("is-active", state.lang === "en");
      el.langEnBtn.setAttribute("aria-pressed", String(state.lang === "en"));
      el.langIdBtn.addEventListener("click", () => setLanguage("id"));
      el.langEnBtn.addEventListener("click", () => setLanguage("en"));
    }

    // Apply initial language & active route
    applyStaticTranslations();
    setRoute(state.activeRoute, {
      updateHash: !window.location.hash,
      scroll: false,
      focusMain: false,
      announce: false
    });

    window.addEventListener("hashchange", () => {
      const hashLang = getQueryParamFromUrl("lang");
      if (hashLang && i18n.SUPPORTED_LANGS.indexOf(hashLang.trim().toLowerCase()) !== -1) {
        setLanguage(hashLang);
      }
      const hashAud = getQueryParamFromUrl("audience");
      if (hashAud && i18n.SUPPORTED_AUDIENCES.indexOf(hashAud.trim().toLowerCase()) !== -1) {
        setAudience(hashAud);
      }
      setRoute(parseRouteFromHash(), { updateHash: false, scroll: true });
    });

    el.modeSimBtn.addEventListener("click", () => switchMode("simulation"));
    el.modeMqttBtn.addEventListener("click", () => switchMode("mqtt"));
    el.mqttReconnectBtn.addEventListener("click", () => {
      if (state.mode === "mqtt") {
        if (state.hwTransport === "local_http") {
          connectLocalHttp();
        } else {
          connectMqttClient();
        }
      }
    });

    if (el.hwTransportMqttBtn) {
      el.hwTransportMqttBtn.addEventListener("click", () => switchHwTransport("mqtt"));
    }
    if (el.hwTransportHttpBtn) {
      el.hwTransportHttpBtn.addEventListener("click", () => switchHwTransport("local_http"));
    }
    if (el.localHttpUrlInput) {
      el.localHttpUrlInput.value = state.localHttpUrl;
      el.localHttpUrlInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (state.localHttpConnState === "online" || state.localHttpConnState === "connecting") {
            disconnectLocalHttp(false);
            renderUI();
            drawChart();
          } else {
            connectLocalHttp();
          }
        }
      });
    }
    if (el.mobileNavToggleBtn) {
      el.mobileNavToggleBtn.addEventListener("click", () => {
        const isOpen = Boolean(el.instrumentHeader && el.instrumentHeader.classList.contains("is-menu-open"));
        setMobileNavOpen(!isOpen);
      });
    }
    document.addEventListener("click", (ev) => {
      if (
        el.instrumentHeader &&
        el.instrumentHeader.classList.contains("is-menu-open") &&
        !el.instrumentHeader.contains(ev.target)
      ) {
        setMobileNavOpen(false);
      }
    });
    if (typeof window.matchMedia === "function") {
      const desktopMq = window.matchMedia("(min-width: 901px)");
      const handleMq = (ev) => {
        if (ev.matches) setMobileNavOpen(false);
      };
      if (typeof desktopMq.addEventListener === "function") {
        desktopMq.addEventListener("change", handleMq);
      }
    }
    if (el.localHttpConnectBtn) {
      el.localHttpConnectBtn.addEventListener("click", () => {
        if (state.localHttpConnState === "online" || state.localHttpConnState === "connecting") {
          disconnectLocalHttp(false);
          renderUI();
          drawChart();
        } else {
          connectLocalHttp();
        }
      });
    }
    if (el.monitoringToggleBtn) {
      el.monitoringToggleBtn.addEventListener("click", handleMonitoringToggleClick);
    }
    if (el.calibrateZeroBtn) {
      el.calibrateZeroBtn.addEventListener("click", handleCalibrateZeroClick);
    }

    if (el.minAngleInput) el.minAngleInput.value = String(state.minAngle);
    if (el.maxAngleInput) el.maxAngleInput.value = String(state.maxAngle);
    if (el.targetCycleInput) el.targetCycleInput.value = String(state.targetCycles);
    if (el.simFlexPauseInput) el.simFlexPauseInput.value = String(state.simFlexPauseSec);
    if (el.simExtPauseInput) el.simExtPauseInput.value = String(state.simExtPauseSec);
    if (el.simDurationMinInput) el.simDurationMinInput.value = String(state.simDurationMin);
    if (el.hwCpmMinInput) el.hwCpmMinInput.value = String(state.hwCpmMinDeg);
    if (el.hwCpmMaxInput) el.hwCpmMaxInput.value = String(state.hwCpmMaxDeg);
    if (el.hwCpmCyclesInput) el.hwCpmCyclesInput.value = String(state.hwCpmCycles);
    if (el.hwCpmFlexPauseInput) el.hwCpmFlexPauseInput.value = String(state.hwCpmFlexPauseSec);
    if (el.hwCpmExtPauseInput) el.hwCpmExtPauseInput.value = String(state.hwCpmExtPauseSec);
    if (el.hwCpmDurationMinInput) el.hwCpmDurationMinInput.value = String(state.hwCpmDurationMin);
    if (el.hwSoftStartInput) el.hwSoftStartInput.value = String(state.hwSoftStartDeg);
    if (el.hwSoftEndInput) el.hwSoftEndInput.value = String(state.hwSoftEndDeg);
    if (el.hwSoftStepInput) el.hwSoftStepInput.value = String(state.hwSoftStepDeg);
    if (el.hwSoftPauseInput) el.hwSoftPauseInput.value = String(state.hwSoftPauseSec);
    if (el.hwSpeedSlider) el.hwSpeedSlider.value = String(state.hwSpeedPct);

    if (el.applyMovementConfigBtn) {
      el.applyMovementConfigBtn.addEventListener("click", applyMovementConfig);
    }
    [
      el.minAngleInput,
      el.maxAngleInput,
      el.targetCycleInput,
      el.simFlexPauseInput,
      el.simExtPauseInput,
      el.simDurationMinInput
    ].forEach((inputEl) => {
      if (!inputEl) return;
      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          applyMovementConfig();
        }
      });
    });

    if (el.hwModeCpmBtn) {
      el.hwModeCpmBtn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        state.hwSubMode = "cpm";
        state.hwTargetErr = null;
        renderUI();
        syncAllSegmentedIndicators(false);
        drawChart();
      });
    }
    if (el.hwModeManualBtn) {
      el.hwModeManualBtn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        state.hwSubMode = "manual";
        state.hwTargetErr = null;
        renderUI();
        syncAllSegmentedIndicators(false);
        drawChart();
      });
    }
    if (el.hwModeSoftFlexBtn) {
      el.hwModeSoftFlexBtn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        state.hwSubMode = "soft_flex";
        state.hwTargetErr = null;
        renderUI();
        syncAllSegmentedIndicators(false);
        drawChart();
      });
    }
    if (el.softFlexDirDescBtn) {
      el.softFlexDirDescBtn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        state.hwSoftDir = "desc";
        state.hwSoftStartDeg = HW_MAX_ANGLE;
        state.hwSoftEndDeg = HW_MIN_ANGLE;
        if (el.hwSoftStartInput) el.hwSoftStartInput.value = String(HW_MAX_ANGLE);
        if (el.hwSoftEndInput) el.hwSoftEndInput.value = String(HW_MIN_ANGLE);
        state.hwTargetErr = null;
        renderUI();
        syncAllSegmentedIndicators(false);
        drawChart();
      });
    }
    if (el.softFlexDirAscBtn) {
      el.softFlexDirAscBtn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        state.hwSoftDir = "asc";
        state.hwSoftStartDeg = HW_MIN_ANGLE;
        state.hwSoftEndDeg = HW_MAX_ANGLE;
        if (el.hwSoftStartInput) el.hwSoftStartInput.value = String(HW_MIN_ANGLE);
        if (el.hwSoftEndInput) el.hwSoftEndInput.value = String(HW_MAX_ANGLE);
        state.hwTargetErr = null;
        renderUI();
        syncAllSegmentedIndicators(false);
        drawChart();
      });
    }
    [
      el.hwSoftStartInput,
      el.hwSoftEndInput,
      el.hwSoftStepInput,
      el.hwSoftPauseInput
    ].forEach((inp) => {
      if (!inp) return;
      inp.addEventListener("input", () => {
        const softRes = validateHwSoftFlexInputs();
        if (softRes.ok) {
          state.hwSoftStartDeg = softRes.startAngle;
          state.hwSoftEndDeg = softRes.endAngle;
          state.hwSoftStepDeg = softRes.stepAngle;
          state.hwSoftPauseSec = softRes.pauseSec;
          state.hwSoftDir = softRes.startAngle < softRes.endAngle ? "asc" : "desc";
          state.hwTargetErr = null;
        } else {
          state.hwTargetErr = { key: softRes.key, params: softRes.params || {} };
        }
        renderUI();
        syncAllSegmentedIndicators(true);
        drawChart();
      });
    });
    [
      el.hwCpmMinInput,
      el.hwCpmMaxInput,
      el.hwCpmCyclesInput,
      el.hwCpmDurationMinInput,
      el.hwCpmFlexPauseInput,
      el.hwCpmExtPauseInput
    ].forEach((inp) => {
      if (!inp) return;
      inp.addEventListener("input", () => {
        const res = validateHwCpmInputs();
        if (res.ok) {
          state.hwCpmMinDeg = res.minClin;
          state.hwCpmMaxDeg = res.maxClin;
          state.hwCpmCycles = res.cycles;
          state.hwCpmFlexPauseSec = res.flexPauseSec;
          state.hwCpmExtPauseSec = res.extPauseSec;
          state.hwCpmDurationMin = res.durationMin;
          state.hwTargetErr = null;
        } else {
          state.hwTargetErr = { key: res.key, params: res.params || {} };
        }
        renderUI();
        drawChart();
      });
    });

    if (el.hwSpeedSlider) {
      el.hwSpeedSlider.addEventListener("input", (event) => {
        const val = parseStrictIntInRange(event.target.value, HW_SPEED_MIN_PCT, HW_SPEED_MAX_PCT);
        if (val !== null) {
          state.hwSpeedPct = val;
          renderUI();
        }
      });
    }
    if (el.clearSessionHistoryBtn) {
      el.clearSessionHistoryBtn.addEventListener("click", clearSessionHistoryList);
    }

    if (el.exportCsvBtn) {
      el.exportCsvBtn.addEventListener("click", exportHardwareCsv);
    }
    if (el.importCsvBtn && el.importCsvFileInput) {
      el.importCsvBtn.addEventListener("click", () => {
        if (state.mode !== "mqtt") return;
        el.importCsvFileInput.value = "";
        el.importCsvFileInput.click();
      });
      el.importCsvFileInput.addEventListener("change", (e) => {
        const file = e.target && e.target.files ? e.target.files[0] : null;
        if (file) {
          importHardwareCsvFile(file);
        }
      });
    }
    if (el.exitImportViewBtn) {
      el.exitImportViewBtn.addEventListener("click", exitImportedHistoryView);
    }
    if (el.exitImportCardBtn) {
      el.exitImportCardBtn.addEventListener("click", exitImportedHistoryView);
    }

    el.startBtn.addEventListener("click", () => {
      if (state.mode === "simulation") {
        startSimulation();
      } else if (state.hwTransport === "local_http") {
        sendLocalHttpCommand("START");
      } else {
        sendMqttCommand("START");
      }
    });
    if (el.pauseResumeBtn) {
      el.pauseResumeBtn.addEventListener("click", () => {
        if (state.mode === "simulation") {
          pauseOrResumeSimulation();
          return;
        }
        const curSt =
          state.hwTransport === "local_http"
            ? state.localHttpTherapyStatus
            : state.mqttTherapyStatus;
        const cmd = String(curSt || "").toUpperCase() === "PAUSED" ? "RESUME" : "PAUSE";
        if (state.hwTransport === "local_http") {
          sendLocalHttpCommand(cmd);
        } else {
          sendMqttCommand(cmd);
        }
      });
    }
    el.stopBtn.addEventListener("click", () => {
      if (state.mode === "simulation") {
        stopSimulation();
      } else if (state.hwTransport === "local_http") {
        sendLocalHttpCommand("STOP");
      } else {
        sendMqttCommand("STOP");
      }
    });
    if (el.resetPositionBtn) {
      el.resetPositionBtn.addEventListener("click", () => {
        if (state.mode === "simulation") return;
        if (state.hwTransport === "local_http") {
          sendLocalHttpCommand("RESET_POSITION");
        } else {
          sendMqttCommand("RESET_POSITION");
        }
      });
    }
    el.resetBtn.addEventListener("click", () => {
      if (state.mode === "simulation") {
        resetSimulation();
      } else {
        resetMqttLocalDisplay();
      }
    });
    el.clearHistoryBtn.addEventListener("click", clearActivityLog);

    el.targetAngleSlider.addEventListener("input", (event) => {
      if (state.mode === "mqtt" && isMqttCommandPending()) return;
      const nextMax = clamp(Number(event.target.value), MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
      state.maxAngle = nextMax;
      state.targetMaxAngle = nextMax;
      if (nextMax < state.minAngle) {
        state.minAngle = nextMax;
        if (el.minAngleInput) el.minAngleInput.value = String(nextMax);
      }
      if (el.maxAngleInput) el.maxAngleInput.value = String(nextMax);
      state.movementConfigErr = null;
      setInvalidFieldHighlight(false, false, false);
      if (state.mode === "simulation") {
        state.currentAngle = state.hasStartedOnce
          ? calculateSimulatedAngle(state.cycleProgress)
          : clamp(state.minAngle, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
      }
      renderUI();
      drawChart();
    });

    el.targetAngleSlider.addEventListener("change", (event) => {
      if (state.mode === "mqtt" && isMqttCommandPending()) return;
      const nextMax = clamp(Number(event.target.value), MIN_KNEE_ANGLE, MAX_SCALE_ANGLE);
      state.maxAngle = nextMax;
      state.targetMaxAngle = nextMax;
      addActivityLog("info", "monitoring.logTargetChanged", {
        min: state.minAngle,
        target: state.maxAngle
      });
    });

    if (el.maxAngleInput) {
      el.maxAngleInput.addEventListener("input", () => {
        const parsedMax = parseFiniteNumber(el.maxAngleInput.value);
        if (parsedMax === null || parsedMax < MIN_KNEE_ANGLE || parsedMax > MAX_SCALE_ANGLE) return;
        const rounded = Math.round(parsedMax * 10) / 10;
        if (el.targetAngleSlider) {
          el.targetAngleSlider.value = String(rounded);
          const pct = (clamp(rounded, MIN_KNEE_ANGLE, MAX_SCALE_ANGLE) / MAX_SCALE_ANGLE) * 100;
          el.targetAngleSlider.style.setProperty("--slider-fill", `${pct}%`);
          lastSliderFillAngle = rounded;
        }
        if (el.targetAngleReadout) {
          el.targetAngleReadout.textContent = `${rounded}°`;
        }
      });
    }

    if (el.hwTargetSlider) {
      el.hwTargetSlider.addEventListener("input", (event) => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        const parsed = parseStrictHardwareTargetAngle(Math.round(Number(event.target.value)));
        if (parsed === null) return;
        state.hwTargetAngle = parsed;
        state.hwTargetInputVal = String(parsed);
        state.hwTargetErr = null;
        if (el.hwTargetInput) el.hwTargetInput.value = String(parsed);
        renderUI();
        drawChart();
      });
    }

    if (el.hwTargetInput) {
      el.hwTargetInput.addEventListener("input", (event) => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        const rawText = event.target.value;
        state.hwTargetInputVal = rawText;
        const parsed = parseStrictHardwareTargetAngle(rawText);
        if (parsed === null) {
          state.hwTargetErr = "monitoring.hwTargetInvalid";
          renderUI();
          return;
        }
        state.hwTargetAngle = parsed;
        state.hwTargetErr = null;
        renderUI();
        drawChart();
      });
    }

    el.speedButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.mode === "mqtt" && isMqttCommandPending()) return;
        const speedVal = Number(btn.getAttribute("data-speed"));
        if (!Number.isFinite(speedVal) || speedVal === state.cycleDurationSec) return;
        state.cycleDurationSec = speedVal;
        addActivityLog("info", "monitoring.logSpeedChanged", { speed: speedVal });
        renderUI();
      });
    });

    window.addEventListener("offline", () => {
      if (state.mode !== "mqtt") return;
      const prev = state.mqttConnState;
      state.mqttConnState = "offline";
      state.mqttReasonKey = "monitoring.reasonBrowserOffline";
      state.mqttReasonParams = {};
      if (prev !== "offline") {
        addActivityLog("warn", "monitoring.logBrowserOffline");
      }
      failPendingMqttCommandOnDisconnect("monitoring.reasonNetworkOfflineBeforeAck");
      renderUI();
    });

    window.addEventListener("online", () => {
      if (state.mode !== "mqtt") return;
      addActivityLog("info", "monitoring.logBrowserOnline");
      if (mqttClient && !mqttClient.connected && !mqttClient.reconnecting) {
        try {
          state.mqttConnState = "connecting";
          state.mqttReasonKey = "monitoring.reasonBrowserOnlineChecking";
          state.mqttReasonParams = {};
          renderUI();
          mqttClient.reconnect();
        } catch (_err) {
          connectMqttClient();
        }
      } else if (!mqttClient) {
        connectMqttClient();
      }
    });

    let chartTouchStart = null;
    el.angleChart.addEventListener("mousemove", (event) => {
      handleChartPointerMove(event.clientX);
    });
    el.angleChart.addEventListener("click", (event) => {
      handleChartSelect(event.clientX);
    });
    el.angleChart.addEventListener("mouseleave", hideChartTooltip);
    el.angleChart.addEventListener(
      "touchstart",
      (event) => {
        if (!event.touches || event.touches.length !== 1) {
          chartTouchStart = null;
          hideChartTooltip();
          return;
        }
        const t = event.touches[0];
        chartTouchStart = { x: t.clientX, y: t.clientY, mode: "pending" };
        handleChartPointerMove(t.clientX);
      },
      { passive: true }
    );
    el.angleChart.addEventListener(
      "touchmove",
      (event) => {
        if (!event.touches || event.touches.length !== 1 || !chartTouchStart) {
          chartTouchStart = null;
          hideChartTooltip();
          return;
        }
        const t = event.touches[0];
        const dx = t.clientX - chartTouchStart.x;
        const dy = t.clientY - chartTouchStart.y;
        if (chartTouchStart.mode === "pending" && Math.hypot(dx, dy) >= 8) {
          chartTouchStart.mode = Math.abs(dy) > Math.abs(dx) ? "scroll" : "scrub";
        }
        if (chartTouchStart.mode === "scroll") {
          hideChartTooltip();
          return;
        }
        handleChartPointerMove(t.clientX);
      },
      { passive: true }
    );
    el.angleChart.addEventListener("touchend", () => {
      chartTouchStart = null;
      hideChartTooltip();
    });
    el.angleChart.addEventListener("touchcancel", () => {
      chartTouchStart = null;
      hideChartTooltip();
    });
    el.angleChart.addEventListener("pointercancel", () => {
      chartTouchStart = null;
      hideChartTooltip();
    });
    window.addEventListener("blur", () => {
      hideChartTooltip();
      disarmAllConfirmations();
    });
    window.addEventListener("pagehide", () => {
      stopSimulationLoopOnly();
      disconnectLocalHttp(true);
    });

    if (el.chartUnpinBtn) {
      el.chartUnpinBtn.addEventListener("click", () => {
        if (state.selectedSampleIndex !== null) {
          state.selectedSampleIndex = null;
          drawChart();
          el.angleChart.focus();
        }
      });
    }

    el.angleChart.addEventListener("keydown", (event) => {
      if (!plottedPoints.length) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        let nextIdx =
          state.hoverSampleIndex !== null
            ? state.hoverSampleIndex + delta
            : state.selectedSampleIndex !== null
              ? state.selectedSampleIndex + delta
              : plottedPoints.length - 1;
        nextIdx = clamp(nextIdx, 0, plottedPoints.length - 1);
        state.hoverSampleIndex = nextIdx;
        drawChart();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const targetIdx =
          state.hoverSampleIndex !== null
            ? state.hoverSampleIndex
            : state.selectedSampleIndex !== null
              ? state.selectedSampleIndex
              : plottedPoints.length - 1;
        state.selectedSampleIndex = state.selectedSampleIndex === targetIdx ? null : targetIdx;
        drawChart();
      } else if (event.key === "Escape") {
        if (state.selectedSampleIndex !== null || state.hoverSampleIndex !== null) {
          event.preventDefault();
          state.selectedSampleIndex = null;
          state.hoverSampleIndex = null;
          hideChartTooltipElement();
          drawChart();
        }
      }
    });

    const signalBusDiagram = document.getElementById("signalBusDiagram");
    if (el.flowPulseToggleBtn && signalBusDiagram) {
      el.flowPulseToggleBtn.addEventListener("click", () => {
        const paused = signalBusDiagram.classList.toggle("is-paused");
        el.flowPulseToggleBtn.setAttribute("aria-pressed", String(paused));
        if (!paused && !prefersReducedMotion()) {
          signalBusDiagram.classList.remove("is-pulsing");
          void signalBusDiagram.offsetWidth;
          signalBusDiagram.classList.add("is-pulsing");
        }
        syncFlowPulseToggleLabel();
      });
    }

    document.addEventListener("keydown", (event) => {
      if (
        event.key === "Tab" &&
        el.instrumentHeader &&
        el.instrumentHeader.classList.contains("is-menu-open") &&
        el.headerNavDrawer &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 900px)").matches
      ) {
        const focusPool = [
          el.mobileNavToggleBtn,
          ...el.headerNavDrawer.querySelectorAll("a[href], button:not([disabled])")
        ].filter((node) => node && node.offsetParent !== null);
        if (focusPool.length > 1) {
          const first = focusPool[0];
          const last = focusPool[focusPool.length - 1];
          if (event.shiftKey && (document.activeElement === first || focusPool.indexOf(document.activeElement) === -1)) {
            event.preventDefault();
            last.focus();
            return;
          }
          if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
            return;
          }
        }
      }

      if (event.key === "Escape") {
        if (el.instrumentHeader && el.instrumentHeader.classList.contains("is-menu-open")) {
          setMobileNavOpen(false);
          if (el.mobileNavToggleBtn) el.mobileNavToggleBtn.focus();
          return;
        }
        disarmAllConfirmations();
        if (state.selectedSampleIndex !== null) {
          state.selectedSampleIndex = null;
          drawChart();
          return;
        }
        if (el.toastRegion && el.toastRegion.children.length > 0) {
          el.toastRegion.innerHTML = "";
          return;
        }
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (state.activeRoute !== "monitoring" || state.mode !== "simulation") return;
      const activeTag = event.target && event.target.closest
        ? event.target.closest("input, textarea, select, button, a, summary, [contenteditable='true'], canvas#angleChart")
        : null;
      if (activeTag) return;

      if (event.key === " ") {
        event.preventDefault();
        if (state.isRunning) {
          stopSimulation();
        } else {
          startSimulation();
        }
      } else if (event.shiftKey && (event.key === "R" || event.key === "r")) {
        event.preventDefault();
        resetSimulation();
      }
    });

    if ("ResizeObserver" in window) {
      const resizeObserver = new ResizeObserver(() => resizeChartCanvas());
      resizeObserver.observe(el.chartContainer);

      const segResizeObserver = new ResizeObserver(() => syncAllSegmentedIndicators(true));
      if (el.primaryNav) segResizeObserver.observe(el.primaryNav);
      if (el.audienceSwitch) segResizeObserver.observe(el.audienceSwitch);
      if (el.langSwitch) segResizeObserver.observe(el.langSwitch);
      if (el.modeSwitch) segResizeObserver.observe(el.modeSwitch);
      if (el.speedSelector) segResizeObserver.observe(el.speedSelector);
      if (el.hwTransportSwitch) segResizeObserver.observe(el.hwTransportSwitch);
      if (el.hwModeSwitch) segResizeObserver.observe(el.hwModeSwitch);
      if (el.softFlexDirSwitch) segResizeObserver.observe(el.softFlexDirSwitch);
    } else {
      window.addEventListener("resize", () => {
        resizeChartCanvas();
        syncAllSegmentedIndicators(true);
      });
    }

    initInteractiveStages();
    initScrollChrome();
    initAmbientSpotlight();
    refreshScrollReveals();

    const syncVisibilityPause = () => {
      document.documentElement.classList.toggle("is-tab-hidden", Boolean(document.hidden));
    };
    syncVisibilityPause();
    document.addEventListener("visibilitychange", syncVisibilityPause);

    document.addEventListener("click", (ev) => {
      const anchor = ev.target && ev.target.closest ? ev.target.closest('a[href^="#"]') : null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") || "";
      if (href === "#" || href.startsWith("#/")) return;
      const targetId = href.slice(1);
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        ev.preventDefault();
        targetEl.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "start"
        });
      }
    });

    state.sessionHistory = loadSessionHistory();
    renderSessionHistory();

    addActivityLog("info", "monitoring.logBootReady");

    renderUI();
    syncAllSegmentedIndicators(true);
    resizeChartCanvas();

    if (prefersReducedMotion()) {
      document.documentElement.classList.add("m-enter-done");
    } else {
      window.requestAnimationFrame(() => {
        document.documentElement.classList.add("m-enter-done");
      });
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        syncAllSegmentedIndicators(true);
        drawChart();
      });
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
