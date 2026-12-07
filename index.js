const AUTH_BASE = "https://api.hubitos.ai/hubitos.api.v1.AuthService";
const REF_SVC_BASE = "https://api.hubitos.ai/hubitos.api.v1.ReferralService";
const MAILTM_BASE = "https://api.mail.tm";

const FREE_LOCKED_COUNT = 10;
const JEDA_ANTAR_AKUN_MS = 2000;
const OTP_MAX_WAIT_MS = 20000;
const OTP_INTERVAL_MS = 2000;
const FETCH_TIMEOUT_MS = 8000;

const BASE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Android 15; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0",
  "Accept": "*/*",
  "Accept-Language": "id-ID,en-ID;q=0.9",
  "Referer": "https://app.hubitos.ai/",
  "connect-protocol-version": "1",
  "content-type": "application/json",
  "Origin": "https://app.hubitos.ai",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-site",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

const randStr = (len, chars = "abcdefghijklmnopqrstuvwxyz0123456789") => {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
};

function findField(obj, keys) {
  if (!obj) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findField(item, keys);
      if (found) return found;
    }
    return null;
  }
  if (typeof obj === "object") {
    for (const k of keys) {
      if (typeof obj[k] === "string" && obj[k].length > 0) return obj[k];
    }
    for (const val of Object.values(obj)) {
      const found = findField(val, keys);
      if (found) return found;
    }
  }
  return null;
}

async function fetchWithRetry(url, options = {}, maxRetry = 2, baseDelayMs = 1200, timeoutMs = FETCH_TIMEOUT_MS) {
  for (let attempt = 1; attempt <= maxRetry; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 && attempt < maxRetry) {
        const retryAfter = Number(res.headers.get("Retry-After"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(6000, retryAfter * 1000)
          : baseDelayMs * attempt;
        await sleep(waitMs);
        continue;
      }
      const text = await res.text();
      let data = text;
      try {
        data = JSON.parse(text);
      } catch (_) {}
      return { status: res.status, data };
    } catch (err) {
      if (attempt < maxRetry) {
        await sleep(baseDelayMs * attempt);
      } else {
        return { status: 0, data: { error: String(err), url } };
      }
    }
  }
}

async function buatMailTm() {
  const secretKey = `${randStr(12)}_${randStr(8)}`;
  let lastInfo = null;

  for (let i = 1; i <= 3; i++) {
    const res = await fetchWithRetry(
      `${MAILTM_BASE}/domains`,
      {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        },
      },
      1,
      1000,
      6000
    );
    lastInfo = res;
    const list = Array.isArray(res.data) ? res.data : res.data?.["hydra:member"];
    if (res.status === 200 && Array.isArray(list) && list.length > 0) {
      const domain = list[0].domain;
      if (domain) {
        for (let attempt = 1; attempt <= 4; attempt++) {
          const username = randStr(10);
          const email = `${username}@${domain}`;

          const acc = await fetchWithRetry(
            `${MAILTM_BASE}/accounts`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({ address: email, secret: secretKey }),
            },
            1,
            1000,
            7000
          );

          if (acc.status === 200 || acc.status === 201) {
            await sleep(400);
            const tok = await fetchWithRetry(
              `${MAILTM_BASE}/token`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ address: email, secret: secretKey }),
              },
              2,
              800,
              7000
            );
            const token = tok.data?.token;
            if (tok.status === 200 && token) {
              return { email, username, mailToken: token };
            }
          }

          await sleep(acc.status === 429 ? 2500 : 1000 * attempt);
        }
        throw new Error("Gagal membuat akun Mail.tm setelah beberapa percobaan");
      }
    }
    await sleep(1000 * i);
  }

  throw new Error(`Gagal mengambil domain Mail.tm (${JSON.stringify(lastInfo)})`);
}

function ekstrakKodeOtp(text) {
  const clean = text.replace(/<[^>]+>/g, " ");
  const labeled = clean.match(/(?:code|otp|verification|verify|kode)[:\s#-]*(\d{4,8})\b/i);
  if (labeled) return labeled[1];
  const standalone = clean.match(/\b(\d{6})\b/) || clean.match(/\b(\d{4,8})\b/);
  return standalone ? standalone[1] : null;
}

async function tungguOtpMailTm(mailToken, maxWaitMs = OTP_MAX_WAIT_MS, intervalMs = OTP_INTERVAL_MS) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    await sleep(intervalMs);
    const listRes = await fetchWithRetry(`${MAILTM_BASE}/messages`, {
      headers: { Authorization: `Bearer ${mailToken}`, Accept: "application/json" },
    }, 1, 800, 6000);
    const msgs = Array.isArray(listRes.data) ? listRes.data : listRes.data?.["hydra:member"];
    if (listRes.status === 200 && Array.isArray(msgs) && msgs.length > 0) {
      const msgId = msgs[0].id;
      const detailRes = await fetchWithRetry(`${MAILTM_BASE}/messages/${msgId}`, {
        headers: { Authorization: `Bearer ${mailToken}`, Accept: "application/json" },
      }, 1, 800, 6000);
      if (detailRes.status === 200 && detailRes.data) {
        const htmlArr = Array.isArray(detailRes.data.html)
          ? detailRes.data.html.join(" ")
          : String(detailRes.data.html || "");
        const combined = `${detailRes.data.subject || ""} ${detailRes.data.text || ""} ${htmlArr}`;
        const otp = ekstrakKodeOtp(combined);
        if (otp) return otp;
      }
    }
  }
  return null;
}

async function daftarSatuAkun(index, prefix, targetCode, env) {
  const displayName = `${prefix}-${randStr(6)}`;
  const deviceToken = env.HUBITOS_DEVICE_TOKEN || "";
  const fallbackToken = env.HUBITOS_FALLBACK_TOKEN || "";

  const mail = await buatMailTm();

  const headers = {
    ...BASE_HEADERS,
    ...(deviceToken ? { "x-device-token": deviceToken } : {}),
  };

  await fetchWithRetry(`${AUTH_BASE}/ListOAuthProviders`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  }, 1, 800, 6000);

  let inviteToken = null;
  if (targetCode) {
    const refRes = await fetchWithRetry(
      `${REF_SVC_BASE}/CaptureReferral`,
      {
        method: "POST",
        headers: { ...headers, "connect-timeout-ms": "2000" },
        body: JSON.stringify({ code: targetCode }),
      },
      1,
      800,
      6000
    );
    inviteToken = findField(refRes.data, [
      "contextToken",
      "referralContextToken",
      "referral_context_token",
      "token",
    ]);
  }
  if (!inviteToken && fallbackToken) {
    inviteToken = fallbackToken;
  }

  const startRes = await fetchWithRetry(`${AUTH_BASE}/StartEmailRegistration`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: mail.email }),
  }, 1, 800, 7000);

  if (startRes.status !== 200) {
    return {
      index,
      email: mail.email,
      displayName,
      ok: false,
      step: "StartEmailRegistration",
      status: startRes.status,
      error: startRes.data,
    };
  }

  const code = await tungguOtpMailTm(mail.mailToken);
  if (!code) {
    return {
      index,
      email: mail.email,
      displayName,
      ok: false,
      step: "OTP",
      error: "OTP tidak ditemukan dalam batas waktu",
    };
  }

  const verifyRes = await fetchWithRetry(`${AUTH_BASE}/VerifyEmailRegistration`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: mail.email, code }),
  }, 1, 800, 7000);

  const ticket = findField(verifyRes.data, [
    "registrationTicket",
    "registration_ticket",
    "ticket",
    "token",
  ]);

  if (verifyRes.status !== 200 || !ticket) {
    return {
      index,
      email: mail.email,
      displayName,
      ok: false,
      step: "VerifyEmailRegistration",
      status: verifyRes.status,
      error: verifyRes.data,
    };
  }

  const regPayload = {
    registrationTicket: ticket,
    displayName,
    ...(inviteToken ? { referralContextToken: inviteToken } : {}),
  };

  const regRes = await fetchWithRetry(`${AUTH_BASE}/RegisterWithEmail`, {
    method: "POST",
    headers,
    body: JSON.stringify(regPayload),
  }, 1, 800, 7000);

  return {
    index,
    email: mail.email,
    displayName,
    ok: regRes.status === 200,
    status: regRes.status,
    response: regRes.data,
  };
}

async function jalankanBatch(targetCount, prefix, targetCode, mode, env) {
  const results = [];
  for (let i = 1; i <= targetCount; i++) {
    try {
      const item = await daftarSatuAkun(i, prefix, targetCode, env);
      results.push(item);
    } catch (err) {
      results.push({ index: i, ok: false, error: String(err) });
    }
    if (i < targetCount) {
      await sleep(JEDA_ANTAR_AKUN_MS);
    }
  }

  const successCount = results.filter((r) => r.ok).length;
  return {
    mode,
    requestedOrLockedCount: targetCount,
    successCount,
    failedCount: targetCount - successCount,
    estimatedBonusCredits: successCount * 100,
    results,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method !== "POST") {
      return jsonResponse({ error: "Gunakan metode POST pada /free atau /pro" }, 405);
    }

    let payload = {};
    try {
      payload = await request.json();
    } catch (_) {
      payload = {};
    }

    const rawCode = typeof payload.code === "string" && payload.code.trim()
      ? payload.code.trim()
      : "";

    const rawPrefix = typeof payload.displayNamePrefix === "string" && payload.displayNamePrefix.trim()
      ? payload.displayNamePrefix.trim()
      : "user";
    const prefix = rawPrefix.replace(/[^a-zA-Z0-9_-]/g, "") || "user";

    if (url.pathname === "/free") {
      const summary = await jalankanBatch(FREE_LOCKED_COUNT, prefix, rawCode, "free", env);
      return jsonResponse(summary, 200);
    }

    if (url.pathname === "/pro") {
      const parsedCount = Number(payload.count);
      const count = Number.isInteger(parsedCount) && parsedCount > 0
        ? Math.min(parsedCount, 100)
        : 10;
      const summary = await jalankanBatch(count, prefix, rawCode, "pro", env);
      return jsonResponse(summary, 200);
    }

    return jsonResponse({ error: "Endpoint tidak ditemukan" }, 404);
  },
};
