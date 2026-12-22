/**
 * Cloudflare Pages Function: POST /api/command
 * Memvalidasi perintah START/STOP dari HMI lalu meneruskannya ke EMQX Cloud
 * Serverless REST API (POST /publish) menggunakan HTTP Basic Authentication.
 *
 * Environment bindings (disimpan sebagai Secret di Cloudflare Pages / .dev.vars):
 * - EMQX_API_BASE   (contoh: https://your-deployment.emqxsl.com:8443/api/v5)
 * - EMQX_APP_ID     (App ID dari EMQX Cloud API Keys)
 * - EMQX_APP_SECRET (App Secret dari EMQX Cloud API Keys)
 */

const COMMAND_TOPIC = "knee-cpm/command";
const MIN_TARGET_ANGLE = 90;
const MAX_TARGET_ANGLE = 180;
const MIN_CYCLES = 1;
const MAX_CYCLES = 500;
const MIN_SPEED_PCT = 60;
const MAX_SPEED_PCT = 100;
const DEFAULT_SPEED_PCT = 100;
const MAX_PAUSE_SEC = 30;
const MAX_SOFT_PAUSE_SEC = 60;
const MIN_SOFT_STEP_DEG = 1;
const MAX_SOFT_STEP_DEG = 90;
const MAX_DURATION_SEC = 3600;
const UPSTREAM_TIMEOUT_MS = 8000;

function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function encodeBasicAuth(appId, appSecret) {
  const bytes = new TextEncoder().encode(`${appId}:${appSecret}`);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(binary)}`;
}

function buildEmqxPublishUrl(apiBase) {
  const trimmed = String(apiBase || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/publish")) return trimmed;
  return `${trimmed}/publish`;
}

function parseBoundedInt(value, minVal, maxVal, fieldName) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minVal || value > maxVal) {
    return {
      ok: false,
      error: `Invalid ${fieldName}. Must be an integer from ${minVal} to ${maxVal}.`
    };
  }
  return { ok: true, value };
}

function parseOptionalBoundedInt(obj, fieldName, minVal, maxVal, defaultValue) {
  if (obj[fieldName] === undefined || obj[fieldName] === null) {
    return { ok: true, value: defaultValue };
  }
  return parseBoundedInt(obj[fieldName], minVal, maxVal, fieldName);
}

export function validateCommandBody(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const command = body.command;
  if (
    command !== "START" &&
    command !== "PAUSE" &&
    command !== "RESUME" &&
    command !== "STOP" &&
    command !== "RESET_POSITION"
  ) {
    return {
      ok: false,
      error: "Invalid command. Only START, PAUSE, RESUME, STOP, and RESET_POSITION are supported."
    };
  }

  if (command === "STOP" || command === "PAUSE" || command === "RESUME" || command === "RESET_POSITION") {
    return {
      ok: true,
      payload: {
        command
      }
    };
  }

  const modeRaw = body.mode === undefined || body.mode === null ? "manual" : body.mode;
  if (modeRaw !== "cpm" && modeRaw !== "manual" && modeRaw !== "soft_flex") {
    return { ok: false, error: "Invalid START mode. Must be 'cpm', 'manual', or 'soft_flex'." };
  }

  const speedCheck = parseOptionalBoundedInt(body, "speed_pct", MIN_SPEED_PCT, MAX_SPEED_PCT, DEFAULT_SPEED_PCT);
  if (!speedCheck.ok) {
    return speedCheck;
  }

  if (modeRaw === "soft_flex") {
    const startCheck = parseBoundedInt(body.start_angle, MIN_TARGET_ANGLE, MAX_TARGET_ANGLE, "start_angle");
    if (!startCheck.ok) {
      return startCheck;
    }
    const endCheck = parseBoundedInt(body.end_angle, MIN_TARGET_ANGLE, MAX_TARGET_ANGLE, "end_angle");
    if (!endCheck.ok) {
      return endCheck;
    }
    if (startCheck.value === endCheck.value) {
      return { ok: false, error: "Invalid Soft Flexing range. start_angle and end_angle must differ." };
    }
    const stepCheck = parseBoundedInt(body.step_angle, MIN_SOFT_STEP_DEG, MAX_SOFT_STEP_DEG, "step_angle");
    if (!stepCheck.ok) {
      return stepCheck;
    }
    const softPauseCheck = parseOptionalBoundedInt(body, "pause_sec", 0, MAX_SOFT_PAUSE_SEC, 0);
    if (!softPauseCheck.ok) {
      return softPauseCheck;
    }
    return {
      ok: true,
      payload: {
        command: "START",
        mode: "soft_flex",
        start_angle: startCheck.value,
        end_angle: endCheck.value,
        step_angle: stepCheck.value,
        pause_sec: softPauseCheck.value,
        speed_pct: speedCheck.value
      }
    };
  }

  if (modeRaw === "manual") {
    const targetCheck = parseBoundedInt(body.target_angle, MIN_TARGET_ANGLE, MAX_TARGET_ANGLE, "target_angle");
    if (!targetCheck.ok) {
      return targetCheck;
    }

    return {
      ok: true,
      payload: {
        command: "START",
        mode: "manual",
        target_angle: targetCheck.value,
        speed_pct: speedCheck.value
      }
    };
  }

  const minCheck = parseBoundedInt(body.min_angle, MIN_TARGET_ANGLE, MAX_TARGET_ANGLE, "min_angle");
  if (!minCheck.ok) {
    return minCheck;
  }

  const maxCheck = parseBoundedInt(body.max_angle, MIN_TARGET_ANGLE, MAX_TARGET_ANGLE, "max_angle");
  if (!maxCheck.ok) {
    return maxCheck;
  }

  if (minCheck.value >= maxCheck.value) {
    return { ok: false, error: "Invalid ROM bounds. min_angle must be strictly less than max_angle." };
  }

  const cyclesCheck = parseBoundedInt(body.cycles, MIN_CYCLES, MAX_CYCLES, "cycles");
  if (!cyclesCheck.ok) {
    return cyclesCheck;
  }

  const flexPauseCheck = parseOptionalBoundedInt(body, "flexion_pause_sec", 0, MAX_PAUSE_SEC, 0);
  if (!flexPauseCheck.ok) {
    return flexPauseCheck;
  }

  const extPauseCheck = parseOptionalBoundedInt(body, "extension_pause_sec", 0, MAX_PAUSE_SEC, 0);
  if (!extPauseCheck.ok) {
    return extPauseCheck;
  }

  const durationCheck = parseOptionalBoundedInt(body, "duration_sec", 0, MAX_DURATION_SEC, 0);
  if (!durationCheck.ok) {
    return durationCheck;
  }

  return {
    ok: true,
    payload: {
      command: "START",
      mode: "cpm",
      min_angle: minCheck.value,
      max_angle: maxCheck.value,
      cycles: cyclesCheck.value,
      speed_pct: speedCheck.value,
      flexion_pause_sec: flexPauseCheck.value,
      extension_pause_sec: extPauseCheck.value,
      duration_sec: durationCheck.value
    }
  };
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== "POST") {
    return jsonResponse(
      405,
      { ok: false, error: "Method not allowed. Use POST." },
      { Allow: "POST" }
    );
  }

  let parsedBody;
  try {
    parsedBody = await request.json();
  } catch (_err) {
    return jsonResponse(400, { ok: false, error: "Malformed JSON request body." });
  }

  const validation = validateCommandBody(parsedBody);
  if (!validation.ok) {
    return jsonResponse(400, { ok: false, error: validation.error });
  }

  const apiBase = env && typeof env.EMQX_API_BASE === "string" ? env.EMQX_API_BASE.trim() : "";
  const appId = env && typeof env.EMQX_APP_ID === "string" ? env.EMQX_APP_ID.trim() : "";
  const appSecret =
    env && typeof env.EMQX_APP_SECRET === "string" ? env.EMQX_APP_SECRET.trim() : "";

  if (!apiBase || !appId || !appSecret) {
    return jsonResponse(500, {
      ok: false,
      error: "Server MQTT API credentials are not configured."
    });
  }

  const publishUrl = buildEmqxPublishUrl(apiBase);
  if (!/^https?:\/\//i.test(publishUrl)) {
    return jsonResponse(500, {
      ok: false,
      error: "Invalid server EMQX_API_BASE configuration."
    });
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamRes = await fetch(publishUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeBasicAuth(appId, appSecret)
      },
      body: JSON.stringify({
        topic: COMMAND_TOPIC,
        payload: JSON.stringify(validation.payload),
        qos: 1,
        retain: false
      }),
      signal: controller.signal
    });

    if (!upstreamRes.ok) {
      return jsonResponse(502, {
        ok: false,
        error: `Broker REST API rejected publish request (HTTP ${upstreamRes.status}).`
      });
    }

    return jsonResponse(200, {
      ok: true,
      topic: COMMAND_TOPIC,
      command: validation.payload.command,
      message: `Command ${validation.payload.command} published to ${COMMAND_TOPIC}.`
    });
  } catch (err) {
    const isTimeout = err && err.name === "AbortError";
    return jsonResponse(isTimeout ? 504 : 502, {
      ok: false,
      error: isTimeout
        ? "Timed out connecting to EMQX REST API."
        : "Unable to reach EMQX REST API."
    });
  } finally {
    clearTimeout(timerId);
  }
}
