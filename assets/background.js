const DEFAULTS = {
  startVotingBelow: 50,
  selectionMode: "vertical-first",
  randomize: true,
  sessionState: "stopped",
  autoExposureEnabled: false,
  autoExposureIntervalMinutes: 3,
  lastMinuteThreshold: 10,
  autoExposureIncludedChallenges: {},
  autoExposureStartedChallenges: {}
};

const GRG_CHALLENGE_RUN_LOCKS = new Set();
const GRG_AUTO_EXPOSURE_ALARM = "grg-auto-exposure-scheduler";
const GRG_LEGACY_AUTO_EXPOSURE_ALARM = "grg-auto-exposure-minute";
const GRG_LAST_MINUTE_OPTIONS = [5, 10, 12, 15, 20, 30];
const GRG_MIN_ALARM_DELAY_MS = 30 * 1000;
const GRG_MOBILE_UA_RULE_ID = 720122;

async function grgEnsureMobileApiUserAgentRule() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) {
    throw new Error("Chrome declarativeNetRequest API is unavailable.");
  }
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [GRG_MOBILE_UA_RULE_ID],
    addRules: [{
      id: GRG_MOBILE_UA_RULE_ID,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{
          header: "user-agent",
          operation: "set",
          value: "GuruShotsIOS/2.41.9 (com.gurushots.app; build:511; iOS 16.7.11) Alamofire/5.10.2"
        }]
      },
      condition: {
        initiatorDomains: [chrome.runtime.id],
        requestDomains: ["api.gurushots.com"],
        urlFilter: "|https://api.gurushots.com/rest_mobile/get_my_active_challenges|",
        resourceTypes: ["xmlhttprequest"]
      }
    }]
  });
}

grgEnsureMobileApiUserAgentRule().catch(error => {
  console.error("GRG Mobile API header rule setup failed:", error?.message || error);
});

function grgGetAutoExposureIntervalMinutes(value) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 3;
}

function grgGetLastMinuteThreshold(value) {
  const minutes = Number(value);
  return GRG_LAST_MINUTE_OPTIONS.includes(minutes) ? minutes : 10;
}

function grgGetStartVotingBelow(value) {
  const threshold = Number(value);
  return Number.isFinite(threshold) && threshold >= 1 && threshold <= 100 ? threshold : 50;
}

async function grgScheduleAutoExposureCycle(delayMs = GRG_MIN_ALARM_DELAY_MS) {
  const settings = await chrome.storage.local.get(["autoExposureEnabled"]);
  await chrome.alarms.clear(GRG_LEGACY_AUTO_EXPOSURE_ALARM);
  if (settings.autoExposureEnabled === true) {
    // Chrome 120+ enforces a 30-second minimum alarm interval.
    const safeDelay = Math.max(GRG_MIN_ALARM_DELAY_MS, Number(delayMs) || GRG_MIN_ALARM_DELAY_MS);
    chrome.alarms.create(GRG_AUTO_EXPOSURE_ALARM, { when: Date.now() + safeDelay });
  } else {
    await chrome.alarms.clear(GRG_AUTO_EXPOSURE_ALARM);
  }
}

async function grgEnsureAutoExposureAlarm() {
  const settings = await chrome.storage.local.get(DEFAULTS);
  const intervalMs = grgGetAutoExposureIntervalMinutes(settings.autoExposureIntervalMinutes) * 60 * 1000;
  await grgScheduleAutoExposureCycle(intervalMs);
}

chrome.runtime.onStartup.addListener(() => { grgEnsureAutoExposureAlarm().catch(console.error); });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === GRG_AUTO_EXPOSURE_ALARM) grgRunAutoExposureCycle().catch(console.error);
});

async function grgNotifyAutoExposureDashboardRefresh(challengeUpdates = []) {
  const tabs = await chrome.tabs.query({
    url: ["https://gurushots.com/*", "https://www.gurushots.com/*"]
  });
  await Promise.all(tabs.filter(tab => tab.id).map(async tab => {
    try {
      await chrome.tabs.sendMessage(tab.id, {
        type: "GRG_AUTO_EXPOSURE_REFRESH",
        challengeUpdates
      });
    } catch {}
  }));
}

async function grgGetSessionTokenFromTab() {
  const tabs = await chrome.tabs.query({ url: ["https://gurushots.com/*", "https://www.gurushots.com/*"] });
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      const result = await chrome.tabs.sendMessage(tab.id, { type: "GRG_GET_AUTO_EXPOSURE_TOKEN" });
      if (typeof result?.token === "string" && result.token.trim()) return result.token;
    } catch {}
  }
  return "";
}

async function grgPostApi(endpoint, token, body) {
  const response = await fetch(`https://api.gurushots.com/rest/${endpoint}`, {
    method: "POST", credentials: "omit",
    headers: { "Accept": "application/json, text/plain, */*", "Content-Type": "application/x-www-form-urlencoded", "X-API-Version": "13", "X-Env": "WEB", "X-Requested-With": "XMLHttpRequest", "X-TOKEN": token },
    body
  });
  const data = await response.json();
  if (!response.ok || !data || typeof data !== "object") throw new Error(`${endpoint} failed (HTTP ${response.status}).`);
  return data;
}

async function grgFetchUpdatedActiveChallenges(token, challengeIds) {
  const ids = [...new Set((Array.isArray(challengeIds) ? challengeIds : [])
    .map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0))];

  if (!ids.length) return [];

  const params = new URLSearchParams();
  ids.forEach((id, index) => {
    params.append(`challenge_ids[${index}]`, String(id));
  });

  const data = await grgPostApi(
    "get_my_active_challenges_update",
    token,
    params
  );

  if (data.success !== true || !Array.isArray(data.challenges)) {
    throw new Error("get_my_active_challenges_update returned an invalid response.");
  }

  return data.challenges;
}
// CLEAN architecture: the Mobile endpoint is authoritative for challenge
// ranking/exposure; the WEB endpoint contributes only fields missing or
// unreliable in the Mobile response (notably TURBO state and mode).
async function grgFetchMobileActiveChallenges(token) {
  const response = await fetch("https://api.gurushots.com/rest_mobile/get_my_active_challenges", {
    method: "POST",
    credentials: "omit",
    headers: {
      "Accept": "*/*",
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "X-Device": "iPhone",
      "X-Requested-With": "XMLHttpRequest",
      "X-Model": "iPhone 15 Pro",
      "Accept-Language": "en-SE;q=1.0, sv-SE;q=0.9, fr-SE;q=0.8, es-SE;q=0.7",
      "X-API-Version": "20",
      "X-Env": "IOS",
      "X-App-Version": "2.41.9",
      "X-Brand": "Apple",
      "X-TOKEN": token
    },
    body: ""
  });
  const responseText = await response.text();
  let data;
  try {
    data = JSON.parse(responseText);
  } catch {
    const detail = responseText.trim().slice(0, 160) || "empty response";
    throw new Error(`Mobile active challenges returned non-JSON (HTTP ${response.status}): ${detail}`);
  }
  if (!response.ok || data?.success !== true || !Array.isArray(data.challenges)) {
    throw new Error(`Mobile active challenges failed (HTTP ${response.status}, code ${data?.error_code ?? "unknown"}).`);
  }
  return data.challenges;
}

async function grgFetchWebActiveChallenges(token) {
  try {
    const data = await grgPostApi("get_my_active_challenges", token, "");
    return data.success === true && Array.isArray(data.challenges) ? data.challenges : null;
  } catch (error) {
    console.warn("GRG WEB challenge overlay unavailable:", error?.message || error);
    return null;
  }
}

function grgMergeActiveChallengeLists(mobileChallenges, webChallenges) {
  const webById = new Map();
  for (const item of Array.isArray(webChallenges) ? webChallenges : []) {
    const id = Number(item?.id);
    if (Number.isSafeInteger(id) && id > 0) webById.set(id, item);
  }

  return mobileChallenges
    .filter(challenge =>
      challenge &&
      String(challenge.status || "").toLowerCase() === "active" &&
      Number.isSafeInteger(Number(challenge.id)) &&
      typeof challenge.url === "string" &&
      /^[a-z0-9-]+$/i.test(challenge.url)
    )
    .map(challenge => {
      const id = Number(challenge.id);
      const overlay = webById.get(id);
      const ranking = challenge.member?.ranking || {};
      const exposure = ranking.exposure || {};
      const total = ranking.total || {};
      return {
        id,
        title: String(challenge.title || "Untitled challenge"),
        url: challenge.url,
        status: challenge.status,
        exposure: Number(exposure.exposure_factor ?? total.exposure ?? 0),
        votes: Number(total.votes ?? 0),
        rank: Number(total.rank ?? 0),
        timeLeft: challenge.time_left || null,
        players: Number(challenge.players ?? 0),
        entries: Number(challenge.entries ?? 0),
        // Mobile ranking stays authoritative; WEB overlays TURBO only.
        turbo: overlay?.member?.turbo || null,
        closeTime: Number(challenge.close_time) || 0
      };
    });
}

function grgShuffle(items) {
  const result = [...items];
  for (let i=result.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [result[i],result[j]]=[result[j],result[i]]; }
  return result;
}

let GRG_AUTO_EXPOSURE_CYCLE_RUNNING = false;

function grgGetNextAutoExposureDelayMs(challenges, freshById, settings, nowMs = Date.now()) {
  const normalDelayMs = grgGetAutoExposureIntervalMinutes(settings.autoExposureIntervalMinutes) * 60 * 1000;
  const finalThresholdMs = grgGetLastMinuteThreshold(settings.lastMinuteThreshold) * 60 * 1000;
  let nextDelayMs = normalDelayMs;
  for (const challenge of challenges) {
    const id = Number(challenge?.id);
    const fresh = freshById.get(id);
    const closeTime = Number(fresh?.close_time ?? challenge?.close_time);
    if (!Number.isFinite(closeTime) || closeTime <= 0) continue;
    const remainingMs = closeTime * 1000 - nowMs;
    if (remainingMs <= 0) continue;
    if (remainingMs <= finalThresholdMs) return GRG_MIN_ALARM_DELAY_MS;
    nextDelayMs = Math.min(nextDelayMs, remainingMs - finalThresholdMs);
  }
  return Math.max(GRG_MIN_ALARM_DELAY_MS, nextDelayMs);
}

async function grgRunAutoExposureCycle() {
  if (GRG_AUTO_EXPOSURE_CYCLE_RUNNING) return;
  GRG_AUTO_EXPOSURE_CYCLE_RUNNING = true;
  let scheduleDelayMs = 3 * 60 * 1000;
  try {
  const settings = await chrome.storage.local.get(DEFAULTS);
  scheduleDelayMs = grgGetAutoExposureIntervalMinutes(settings.autoExposureIntervalMinutes) * 60 * 1000;
  if (settings.autoExposureEnabled !== true) return;
  const token = await grgGetSessionTokenFromTab();
  if (!token) return;
  const activeChallengesRaw = await grgFetchMobileActiveChallenges(token);
  const activeChallenges = activeChallengesRaw.filter(c =>
    c &&
    String(c.status || "").toLowerCase() === "active" &&
    Number.isSafeInteger(Number(c.id)) &&
    typeof c.url === "string" &&
    /^[a-z0-9-]+$/i.test(c.url)
  );
  // CLEAN's Mobile active-challenges read already carries fresh member ranking
  // and close_time; no get_my_active_challenges_update request is needed.
  const freshById = new Map(activeChallenges.map(challenge => [Number(challenge.id), challenge]));
  scheduleDelayMs = grgGetNextAutoExposureDelayMs(activeChallenges, freshById, settings);
  const included = settings.autoExposureIncludedChallenges &&
    typeof settings.autoExposureIncludedChallenges === "object"
      ? settings.autoExposureIncludedChallenges : {};
  const started = settings.autoExposureStartedChallenges &&
    typeof settings.autoExposureStartedChallenges === "object"
      ? { ...settings.autoExposureStartedChallenges } : {};
  const cycleAudit = [];
  let dashboardRefreshNeeded = false;
  const now = Math.floor(Date.now()/1000);
  const threshold = grgGetLastMinuteThreshold(settings.lastMinuteThreshold);
  const startVotingBelow = grgGetStartVotingBelow(settings.startVotingBelow);
  for (const item of activeChallenges) {
    const id = Number(item.id);
    const audit = { id, title: String(item.title || ""), result: "checking" };
    cycleAudit.push(audit);
    // Auto Exposure requires explicit per-challenge opt-in.
    // Manual VOTE and TURBO are unaffected.
    const challengeIdKey = String(id);
    if (included[challengeIdKey] !== true) {
      audit.result = "not-selected-by-checkbox";
      delete started[challengeIdKey];
      continue;
    }
    if (GRG_CHALLENGE_RUN_LOCKS.has(id)) { audit.result = "already-running"; continue; }
    const fresh = freshById.get(id);
    const closeTime = Number(fresh?.close_time ?? item.close_time);
    if (!fresh || !Number.isFinite(closeTime) || closeTime <= now) { audit.result = "closed-or-invalid-close-time"; continue; }
    GRG_CHALLENGE_RUN_LOCKS.add(id);
    try {
      const challengeData = await grgPostApi("get_challenge", token, new URLSearchParams({challenge_url:item.url}));
      if (challengeData.success !== true || !challengeData.challenge || Number(challengeData.challenge.id)!==id || challengeData.member?.is_joined !== true) { audit.result = "not-joined-or-challenge-read-failed"; continue; }
      const voteData = await grgPostApi("get_vote_data", token, new URLSearchParams({c_id:String(id),url:challengeData.challenge.url||item.url}));
      if (voteData.success !== true || voteData.voting?.is_voting_open !== true) { audit.result = "voting-closed-or-vote-data-failed"; continue; }
      const exposure = Number(voteData.voting?.exposure?.exposure_factor);
      if (!Number.isFinite(exposure)) { audit.result = "invalid-exposure"; continue; }
      if (exposure >= 100) {
        audit.result = "already-at-100";
        delete started[challengeIdKey];
        continue;
      }

      // The configured threshold starts the challenge's voting cycle.
      // Once started, continue on later cycles until exposure reaches 100%.
      if (started[challengeIdKey] !== true) {
        if (exposure >= startVotingBelow) {
          audit.result = "waiting-for-trigger";
          continue;
        }
        started[challengeIdKey] = true;
      }
      const voteLimit = Math.floor(Number(voteData.voting?.vote_limit));
      const imagesLimit = Number(voteData.voting?.images_limit);
      if (!Number.isFinite(voteLimit) || voteLimit <= 0) {
        audit.result = "invalid-vote-limits";
        continue;
      }
      const caps = [voteLimit, 200];
      if (Number.isFinite(imagesLimit) && imagesLimit > 0) {
        caps.push(Math.floor(imagesLimit));
      }
      const allowed = Math.min(...caps);
      if (!Number.isSafeInteger(allowed) || allowed <= 0) {
        audit.result = "no-vote-capacity";
        continue;
      }

      // CLEAN selection model: each WEB photo contributes its own image.ratio.
      // Keep WEB tokens for the existing WEB submit_votes endpoint.
      const seen = new Set();
      const candidates = [];
      for (const photo of (Array.isArray(voteData.images) ? voteData.images : [])) {
        if (!photo || typeof photo.token !== "string" || !photo.token.trim() || seen.has(photo.token)) {
          continue;
        }
        seen.add(photo.token);
        const imageRatio = Number(photo.ratio);
        if (!Number.isFinite(imageRatio) || imageRatio <= 0) continue;
        candidates.push({ token: photo.token, ratio: imageRatio });
      }

      // Aim for a small safety margin above 100% because the real
      // exposure can finish slightly below the per-image ratio estimate.
      const selectionTargetExposure = 105;
      const ordered = grgShuffle(candidates);
      const selected = [];
      let estimatedExposure = exposure;
      for (const photo of ordered) {
        if (estimatedExposure >= selectionTargetExposure || selected.length >= allowed) break;
        selected.push(photo);
        estimatedExposure += photo.ratio;
      }

      const finalPhase = (closeTime - now) > 0 && (closeTime - now) <= threshold * 60;
      if (!selected.length) {
        audit.result = candidates.length ? "no-vote-capacity" : "no-usable-image-ratios";
        continue;
      }
      const tokens = selected.map(photo => photo.token);
      const estimatedTargetReached = estimatedExposure >= selectionTargetExposure;
      const body=new URLSearchParams(); body.set("c_id",String(id)); body.set("c_token","");
      tokens.forEach((v,i)=>{body.set(`tokens[${i}]`,v);body.set(`viewed_tokens[${i}]`,v);});
      let confirmed=false;
      try {
        const response=await fetch("https://api.gurushots.com/rest/submit_votes",{method:"POST",credentials:"omit",headers:{"Accept":"application/json, text/plain, */*","Content-Type":"application/x-www-form-urlencoded","X-API-Version":"13","X-Env":"WEB","X-Requested-With":"XMLHttpRequest","X-TOKEN":token},body});
        const data=await response.json(); confirmed=response.ok&&data?.success===true;
      } catch {}
      if(!confirmed) {
        audit.result = "submission-unconfirmed";
      } else {
        audit.result = estimatedTargetReached
          ? "votes-confirmed-estimated-105"
          : "votes-confirmed-partial";
        audit.submittedCount = tokens.length;
        audit.estimatedExposureAfterBatch = Number(estimatedExposure.toFixed(2));
        audit.estimatedTargetReached = estimatedTargetReached;
        audit.finalPhase = finalPhase;
        dashboardRefreshNeeded = true;
      }
    } catch (error) {
      audit.result = "error";
      audit.error = error?.message || String(error);
      console.warn("GRG Auto Exposure cycle skipped:",id,error?.message||error);
    } finally { GRG_CHALLENGE_RUN_LOCKS.delete(id); }
  }
    // Fetch authoritative WEB rankings after GuruShots confirms a vote batch.
  if (dashboardRefreshNeeded) {
    let challengeUpdates = [];
    try {
      challengeUpdates = await grgFetchUpdatedActiveChallenges(
        token,
        activeChallenges.map(challenge => challenge.id)
      );
    } catch (error) {
      console.warn("GRG Auto Exposure ranking refresh failed:", error?.message || error);
    }
    await grgNotifyAutoExposureDashboardRefresh(challengeUpdates);
  }
  scheduleDelayMs = grgGetNextAutoExposureDelayMs(activeChallenges, freshById, settings, Date.now());
  await chrome.storage.local.set({
    autoExposureStartedChallenges: started,
    autoExposureLastCycleAudit: {
      checkedAt: new Date().toISOString(),
      selectedCount: activeChallenges.filter(challenge =>
        included[String(Number(challenge.id))] === true
      ).length,
      results: cycleAudit
    }
  });
  console.info("GRG Auto Exposure cycle audit:", cycleAudit);
  } finally {
    try {
      await grgScheduleAutoExposureCycle(scheduleDelayMs);
    } catch (error) {
      console.warn("GRG Auto Exposure reschedule failed:", error?.message || error);
    }
    GRG_AUTO_EXPOSURE_CYCLE_RUNNING = false;
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const missing = {};

  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (current[key] === undefined) missing[key] = value;
  }

  if (Object.keys(missing).length) {
    await chrome.storage.local.set(missing);
  }
  await grgEnsureAutoExposureAlarm();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "GRG_GET_VERSION") {
    sendResponse({ version: chrome.runtime.getManifest().version });
    return;
  }

  if (message?.type === "GRG_GET_SETTINGS") {
    chrome.storage.local.get(DEFAULTS).then(sendResponse);
    return true;
  }

  if (message?.type === "GRG_GET_AUTO_EXPOSURE_ALARM") {
    chrome.alarms.get(GRG_AUTO_EXPOSURE_ALARM, alarm => {
      sendResponse({
        enabled: alarm?.scheduledTime != null,
        scheduledTime: alarm?.scheduledTime ?? null
      });
    });
    return true;
  }

  if (message?.type === "GRG_SET_AUTO_EXPOSURE_INCLUSION") {
    (async () => {
      const challengeId = Number(message.challengeId);
      if (!Number.isSafeInteger(challengeId) || challengeId <= 0) {
        sendResponse({ ok: false, error: "Invalid challenge ID." });
        return;
      }

      const current = await chrome.storage.local.get([
        "autoExposureIncludedChallenges",
        "autoExposureStartedChallenges"
      ]);

      const included = current.autoExposureIncludedChallenges &&
        typeof current.autoExposureIncludedChallenges === "object"
          ? { ...current.autoExposureIncludedChallenges } : {};

      const started = current.autoExposureStartedChallenges &&
        typeof current.autoExposureStartedChallenges === "object"
          ? { ...current.autoExposureStartedChallenges } : {};

      const key = String(challengeId);

      if (message.included === true) {
        included[key] = true;
      } else {
        delete included[key];
        delete started[key];
      }

      await chrome.storage.local.set({
        autoExposureIncludedChallenges: included,
        autoExposureStartedChallenges: started
      });

      sendResponse({
        ok: true,
        challengeId,
        included: included[key] === true
      });
    })().catch(error => sendResponse({
      ok: false,
      error: error?.message || "Could not save the Auto Exposure challenge selection."
    }));
    return true;
  }
  if (message?.type === "GRG_SET_AUTO_EXPOSURE") {
    (async () => {
      const enabled = message.enabled === true;
      const threshold = grgGetLastMinuteThreshold(message.lastMinuteThreshold);
      const interval = grgGetAutoExposureIntervalMinutes(message.autoExposureIntervalMinutes);
      const startVotingBelow = grgGetStartVotingBelow(message.startVotingBelow);
      await chrome.storage.local.set({ autoExposureEnabled: enabled, autoExposureIntervalMinutes: interval, lastMinuteThreshold: threshold, startVotingBelow });
      if (enabled) await grgEnsureAutoExposureAlarm();
      else await grgScheduleAutoExposureCycle();
      sendResponse({ ok: true, autoExposureEnabled: enabled, autoExposureIntervalMinutes: interval, lastMinuteThreshold: threshold, startVotingBelow });
    })().catch(error => sendResponse({ ok: false, error: error?.message || "Could not update Auto Exposure." }));
    return true;
  }

  if (message?.type === "GRG_SET_STATE" &&
      ["running", "paused", "stopped"].includes(message.state)) {
    chrome.storage.local.set({ sessionState: message.state }).then(() => {
      sendResponse({ ok: true, state: message.state });
    });
    return true;
  }

  if (message?.type === "GRG_GET_ACTIVE_CHALLENGES") {
    const pageUrl = sender.url || "";
    const token = message.token;

    if (!/^https:\/\/(www\.)?gurushots\.com\//i.test(pageUrl)) {
      sendResponse({ ok: false, error: "Unauthorized origin." });
      return;
    }
    if (typeof token !== "string" || !token.trim()) {
      sendResponse({ ok: false, error: "Session token is unavailable." });
      return;
    }

    (async () => {
      try {
        // Match CLEAN: launch both reads together; Mobile owns exposure/ranking.
        const [mobileChallenges, webChallenges] = await Promise.all([
          grgFetchMobileActiveChallenges(token),
          grgFetchWebActiveChallenges(token)
        ]);
        const challenges = grgMergeActiveChallengeLists(mobileChallenges, webChallenges);
        sendResponse({ ok: true, challenges, webOverlayAvailable: Array.isArray(webChallenges) });
      } catch (error) {
        sendResponse({
          ok: false,
          error: error?.message || "Could not retrieve active challenges."
        });
      }
    })();
    return true;
  }
  if (message?.type === "GRG_GET_VOTE_DATA") {
    const pageUrl = sender.url || "";
    const token = message.token;
    const slug = message.challengeUrl;

    if (!/^https:\/\/(www\.)?gurushots\.com\//i.test(pageUrl)) {
      sendResponse({ ok: false, error: "Unauthorized origin." });
      return;
    }

    if (typeof token !== "string" || !token.trim()) {
      sendResponse({ ok: false, error: "Session token is unavailable." });
      return;
    }

    if (typeof slug !== "string" || !/^[a-z0-9-]+$/i.test(slug)) {
      sendResponse({ ok: false, error: "Invalid challenge slug." });
      return;
    }

    (async () => {
      try {
        const headers = {
          "Accept": "application/json, text/plain, */*",
          "Content-Type": "application/x-www-form-urlencoded",
          "X-API-Version": "13",
          "X-Env": "WEB",
          "X-Requested-With": "XMLHttpRequest",
          "X-TOKEN": token
        };

        // 1. Identify the challenge using the URL slug.
        const challengeResponse = await fetch(
          "https://api.gurushots.com/rest/get_challenge",
          {
            method: "POST",
            credentials: "omit",
            headers,
            body: new URLSearchParams({ challenge_url: slug })
          }
        );

        const challengeData = await challengeResponse.json();
        const challenge = challengeData.challenge;

        if (!challengeResponse.ok || challengeData.success !== true ||
            !challenge?.id) {
          sendResponse({
            ok: false,
            stage: "get_challenge",
            httpStatus: challengeResponse.status,
            errorCode: challengeData.error_code ?? null,
            error: "Could not identify the challenge."
          });
          return;
        }

        // 2. Retrieve voting data using the identified ID.
        const voteResponse = await fetch(
          "https://api.gurushots.com/rest/get_vote_data",
          {
            method: "POST",
            credentials: "omit",
            headers,
            body: new URLSearchParams({
              c_id: String(challenge.id),
              url: challenge.url || slug
            })
          }
        );

        const voteData = await voteResponse.json();

        if (!voteResponse.ok || voteData.success !== true) {
          sendResponse({
            ok: false,
            stage: "get_vote_data",
            httpStatus: voteResponse.status,
            challengeId: challenge.id,
            challengeTitle: challenge.title ?? null,
            errorCode: voteData.error_code ?? null,
            error: "Challenge identified, but voting data could not be retrieved."
          });
          return;
        }

        sendResponse({
          ok: true,
          challengeId: challenge.id,
          challengeTitle: challenge.title ?? null,
          challengeUrl: challenge.url || slug,
          challengeStatus: challenge.status ?? null,
          isJoined: challengeData.member?.is_joined ?? null,
          submitState: challengeData.member?.submit_state ?? null,
          exposure: voteData.voting?.exposure?.exposure_factor ?? null,
          votingOpen: voteData.voting?.is_voting_open ?? null,
          imagesCount: Array.isArray(voteData.images)
            ? voteData.images.length : null,
          voteLimit: voteData.voting?.vote_limit ?? null,
          photoRecords: (voteData.images || []).map(image => ({
            token: image.token,
            width: image.width,
            height: image.height,
            adult: image.adult === true
          })),
          voteExposureFactor: voteData.voting?.exposure?.vote_exposure_factor ?? null,
          exposureDetails: voteData.voting?.exposure ?? null,
          votingPower: voteData.member?.voting_power ?? null,
          imagesLimit: voteData.voting?.images_limit ?? null,
          imageFields: [...new Set(
            (voteData.images || []).flatMap(image => Object.keys(image))
          )],
          voteRelatedFields: [...new Set(
            (voteData.images || []).flatMap(image => Object.keys(image))
          )].filter(key => /vote|view|seen|select|used|status|eligible/i.test(key)),
          imageSample: (voteData.images || []).slice(0, 3).map(image =>
            Object.fromEntries(
              Object.entries(image).filter(([key]) =>
                !/token|secret|password|auth/i.test(key)
              )
            )
          )
        });
      } catch (error) {
        sendResponse({
          ok: false,
          error: error?.message || "API communication error."
        });
      }
    })();

    return true;
  }
});


// GRG AutoVoter: one-shot vote submission.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "GRG_SUBMIT_VOTES") return;

  const pageUrl = sender.url || "";
  const token = message.sessionToken;
  const challengeId = Number(message.challengeId);
  const tokens = message.tokens;
  const voteLimit = Number(message.voteLimit);

  if (!/^https:\/\/(www\.)?gurushots\.com\//i.test(pageUrl)) {
    sendResponse({ ok: false, error: "Unauthorized origin." });
    return;
  }

  if (typeof token !== "string" || !token.trim()) {
    sendResponse({ ok: false, error: "Session unavailable." });
    return;
  }

  if (!Number.isSafeInteger(challengeId) || challengeId <= 0) {
    sendResponse({ ok: false, error: "Invalid challenge ID." });
    return;
  }

  if (!Array.isArray(tokens) || tokens.length === 0 ||
      tokens.length > 200 ||
      !tokens.every(t => typeof t === "string" && t.trim())) {
    sendResponse({ ok: false, error: "Invalid vote list." });
    return;
  }

  if (new Set(tokens).size !== tokens.length) {
    sendResponse({ ok: false, error: "Duplicate tokens detected." });
    return;
  }

  if (!Number.isFinite(voteLimit) || voteLimit <= 0 ||
      tokens.length > Math.floor(voteLimit)) {
    sendResponse({ ok: false, error: "Vote limit exceeded." });
    return;
  }

  if (GRG_CHALLENGE_RUN_LOCKS.has(challengeId)) {
    sendResponse({ ok: false, error: "Another GRG action is already running for this challenge." });
    return;
  }
  GRG_CHALLENGE_RUN_LOCKS.add(challengeId);
  (async () => {
    try {
      const body = new URLSearchParams();
      body.set("c_id", String(challengeId));
      body.set("c_token", "");

      tokens.forEach((value, index) => {
        body.set(`tokens[${index}]`, value);
        body.set(`viewed_tokens[${index}]`, value);
      });

      const response = await fetch(
        "https://api.gurushots.com/rest/submit_votes",
        {
          method: "POST",
          credentials: "omit",
          headers: {
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/x-www-form-urlencoded",
            "X-API-Version": "13",
            "X-Env": "WEB",
            "X-Requested-With": "XMLHttpRequest",
            "X-TOKEN": token
          },
          body
        }
      );

      let data;
      try {
        data = await response.json();
      } catch {
        sendResponse({
          ok: false,
          uncertain: true,
          httpStatus: response.status,
          error: "Unknown API response. DO NOT resubmit votes."
        });
        return;
      }

      if (!response.ok || data.success !== true) {
        sendResponse({
          ok: false,
          uncertain: response.ok,
          httpStatus: response.status,
          errorCode: data.error_code ?? null,
          error: "GuruShots did not confirm the votes. No retry will be attempted."
        });
        return;
      }

      sendResponse({
        ok: true,
        confirmed: true,
        httpStatus: response.status,
        submittedCount: tokens.length
      });
    } catch (error) {
      sendResponse({
        ok: false,
        uncertain: true,
        error: error?.message || "Network error. DO NOT resubmit votes."
      });
    } finally {
      GRG_CHALLENGE_RUN_LOCKS.delete(challengeId);
    }
  })();

  return true;
});


// GRG AutoVoter: toolbar button toggles the page panel.
// GRG AutoVoter: manually played Classic TURBO mini-game.
const GRG_TURBO_ACTIVE_RUNS = new Set();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "GRG_PLAY_TURBO") return;
  const pageUrl = sender.url || "";
  const token = message.sessionToken;
  const challengeId = Number(message.challengeId);

  if (!/^https:\/\/(www\.)?gurushots\.com\//i.test(pageUrl)) {
    sendResponse({ ok: false, error: "Unauthorized origin." }); return;
  }
  if (typeof token !== "string" || !token.trim()) {
    sendResponse({ ok: false, error: "Session unavailable." }); return;
  }
  if (!Number.isSafeInteger(challengeId) || challengeId <= 0) {
    sendResponse({ ok: false, error: "Invalid challenge ID." }); return;
  }
  if (GRG_TURBO_ACTIVE_RUNS.has(challengeId) || GRG_CHALLENGE_RUN_LOCKS.has(challengeId)) {
    sendResponse({ ok: false, error: "Classic TURBO is already running." }); return;
  }
  GRG_TURBO_ACTIVE_RUNS.add(challengeId);
  GRG_CHALLENGE_RUN_LOCKS.add(challengeId);

  (async () => {
    const headers = {
      "Accept": "*/*",
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "X-API-Version": "13",
      "X-Env": "WEB",
      "X-Requested-With": "XMLHttpRequest",
      "X-TOKEN": token
    };
    const postJson = async (endpoint, body) => {
      const response = await fetch(`https://api.gurushots.com/rest/${endpoint}`, {
        method: "POST", credentials: "omit", headers, body
      });
      let data;
      try { data = await response.json(); }
      catch { throw new Error(`Unreadable response from ${endpoint}.`); }
      if (!response.ok || !data || typeof data !== "object") {
        throw new Error(`GuruShots request failed at ${endpoint} (HTTP ${response.status}).`);
      }
      return data;
    };
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const delay = 1200;

    try {
      // Revalidate with the same CLEAN split: Mobile confirms active status
      // and close_time; WEB supplies the authoritative TURBO state and mode.
      const [mobileChallenges, webChallenges] = await Promise.all([
        grgFetchMobileActiveChallenges(token),
        grgFetchWebActiveChallenges(token)
      ]);
      if (!Array.isArray(webChallenges)) {
        throw new Error("Could not verify current WEB TURBO status.");
      }
      const challenge = mobileChallenges.find(item =>
        Number(item?.id) === challengeId &&
        String(item?.status || "").toLowerCase() === "active"
      );
      if (!challenge) throw new Error("This challenge is no longer active.");
      const webChallenge = webChallenges.find(item =>
        Number(item?.id) === challengeId &&
        String(item?.status || "").toLowerCase() === "active"
      );
      if (!webChallenge) throw new Error("Current WEB challenge data is unavailable.");
      const turbo = webChallenge.member?.turbo;
      const now = Math.floor(Date.now() / 1000);
      const timerReady = turbo?.state === "TIMER" &&
        typeof turbo.time_to_open === "number" && turbo.time_to_open <= now;
      const playable = turbo?.state === "FREE" ||
        turbo?.state === "IN_PROGRESS" || timerReady;

      if (Number(challenge.close_time) <= now) throw new Error("This challenge has already closed.");
      const mode = turbo?.mode;
      if (mode !== "classic" && mode !== "snap") {
        throw new Error("Not confirmed as Classic or SNAP TURBO. No game was started.");
      }
      if (!playable) throw new Error(`${mode === "snap" ? "SNAP" : "Classic"} TURBO is not ready (state: ${turbo?.state || "unknown"}).`);

      if (mode === "snap") {
        const sessionData = await postJson("start_turbo_session",
          new URLSearchParams({ challenge_id: String(challengeId), supports_scores: "true" }));

        if (sessionData.success !== true || sessionData.session_type !== "2.0" ||
            !sessionData.session_id || !Array.isArray(sessionData.images) ||
            sessionData.images.length !== 10 ||
            !Number.isInteger(sessionData.position) ||
            sessionData.position < 0 || sessionData.position > 10 ||
            (sessionData.kind !== undefined && sessionData.kind !== "snap")) {
          throw new Error("SNAP session response is invalid or unsupported.");
        }

        // GuruShots returns image_id/member_id in snake_case. Normalize to the
        // camelCase shape used by the rest of the V2 SNAP flow (as CLEAN does).
        const images = sessionData.images.map(image => ({
          ...image,
          imageId: image?.image_id,
          memberId: image?.member_id
        }));
        const position = sessionData.position;
        const sessionId = String(sessionData.session_id);
        if (images.some(image =>
          !/^[a-f0-9]{32}$/i.test(image.imageId || "") ||
          !/^[a-f0-9]{32}$/i.test(image.memberId || "")
        )) {
          throw new Error("SNAP session contains an invalid image ID or member ID.");
        }
        if (position === 10) {
          throw new Error("SNAP has 10 answered positions, but server completion was not confirmed.");
        }

        let submitted = 0;
        let completed = false;
        for (let i = position; i < images.length; i++) {
          const result = await postJson("submit_snap_vote",
            new URLSearchParams({
              session_id: sessionId,
              image_id: String(images[i].imageId),
              vote: "yes"
            }));

          if (result.success !== true) {
            throw new Error(`SNAP vote ${i + 1}/10 was not confirmed by the server. No retry was attempted.`);
          }
          submitted++;

          if (result.completed === true) {
            if (i !== 9) throw new Error("SNAP server reported completion before the tenth image.");
            completed = true;
          }

          if (i < 9) await sleep(2000);
        }

        if (!completed) {
          throw new Error("All remaining SNAP votes were submitted, but server completion was not confirmed.");
        }

        sendResponse({
          ok: true,
          mode: "snap",
          completed: true,
          answered: 10,
          submitted
        });
        return;
      }

      // CLEAN getChallengeTurbo(): /rest/get_challenge_turbo
      const battleData = await postJson("get_challenge_turbo",
        new URLSearchParams({ challenge_id: String(challengeId) }));
      if (battleData.success !== true || !Array.isArray(battleData.images)) throw new Error("Classic TURBO battle response was unsuccessful or incomplete.");

      let played = 0, correct = 0, flipped = 0, doubleFailed = 0, won = false;
      // CLEAN runTurboMiniGame()/playTurboBattle(): same pair order and 1200 ms delays.
      for (const battle of battleData.images) {
        if (!battle || typeof battle !== "object" ||
            (battle.is_success !== null && typeof battle.is_success !== "boolean")) {
          throw new Error("Malformed Classic TURBO battle state.");
        }
        if (battle.is_success !== null) continue;
        const firstId = battle.first_image?.id;
        const secondId = battle.second_image?.id;
        if (!firstId || !secondId) { doubleFailed++; continue; }
        played++;

        const submitSelection = async imageId => {
          const result = await postJson("submit_challenge_turbo_selection",
            new URLSearchParams({ challenge_id: String(challengeId), image_id: String(imageId) }));
          return {
            ok: result.success === true && result.is_successful_selection === true,
            state: result.state || null
          };
        };

        const first = await submitSelection(firstId);
        if (first.ok) {
          correct++;
          if (first.state === "WON") { won = true; break; }
        } else {
          await sleep(delay);
          const second = await submitSelection(secondId);
          if (second.ok) {
            correct++; flipped++;
            if (second.state === "WON") { won = true; break; }
          } else {
            doubleFailed++;
          }
        }
        await sleep(delay);
      }

      sendResponse({ ok: true, won, played, correct, flipped, doubleFailed });
    } catch (error) {
      sendResponse({ ok: false, error: error?.message || "Classic TURBO request failed." });
    } finally {
      GRG_TURBO_ACTIVE_RUNS.delete(challengeId);
      GRG_CHALLENGE_RUN_LOCKS.delete(challengeId);
    }
  })();
  return true;
});


chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !/^https:\/\/(www\.)?gurushots\.com\//i.test(tab.url || "")) {
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: "GRG_TOGGLE_PANEL"
    });
  } catch (error) {
    console.warn("GRG panel toggle failed:", error.message);
  }
});