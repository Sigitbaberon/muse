const AUTH_BASE = "https://api.hubitos.ai/hubitos.api.v1.AuthService";
const REF_SVC_BASE = "https://api.hubitos.ai/hubitos.api.v1.ReferralService";
const GM_API = "https://api.guerrillamail.com/ajax.php";

const FREE_LOCKED_COUNT = 10;
const BONUS_PER_SUCCESS = 100;
const JEDA_ANTAR_AKUN_MS = 2500;
const OTP_MAX_WAIT_MS = 35000;
const OTP_INTERVAL_MS = 2500;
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

const buatPasswordInternal = () => {
  const upper = randStr(2, "ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  const lower = randStr(5, "abcdefghijklmnopqrstuvwxyz");
  const digits = randStr(3, "0123456789");
  const sym = randStr(2, "!@#$%*");
  return `${upper}${lower}${digits}${sym}`;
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

async function buatEmailGuerrilla() {
  const res = await fetchWithRetry(
    `${GM_API}?f=get_email_address&lang=en`,
    {
      headers: {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
    },
    2,
    1000,
    7000
  );

  const email = res.data?.email_addr;
  const sidToken = res.data?.sid_token;

  if (res.status !== 200 || !email || !sidToken) {
    throw new Error(`Inbox gagal dibuat (${JSON.stringify(res)})`);
  }

  return { email, sidToken };
}

function ekstrakKodeOtp(text) {
  const clean = String(text || "").replace(/<[^>]+>/g, " ");
  const labeled = clean.match(/(?:code|otp|verification|verify|kode)[:\s#-]*(\d{4,8})\b/i);
  if (labeled) return labeled[1];
  const standalone = clean.match(/\b(\d{6})\b/) || clean.match(/\b(\d{4,8})\b/);
  return standalone ? standalone[1] : null;
}

async function tungguOtpGuerrilla(sidToken, maxWaitMs = OTP_MAX_WAIT_MS, intervalMs = OTP_INTERVAL_MS) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    await sleep(intervalMs);
    const listRes = await fetchWithRetry(
      `${GM_API}?f=get_email_list&offset=0&sid_token=${encodeURIComponent(sidToken)}`,
      {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        },
      },
      1,
      800,
      6000
    );

    const list = Array.isArray(listRes.data?.list) ? listRes.data.list : [];
    const validMsg = list.find((m) => m && m.mail_id && String(m.mail_id) !== "1");
    if (listRes.status === 200 && validMsg) {
      const detailRes = await fetchWithRetry(
        `${GM_API}?f=fetch_email&email_id=${encodeURIComponent(validMsg.mail_id)}&sid_token=${encodeURIComponent(sidToken)}`,
        {
          headers: {
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          },
        },
        1,
        800,
        6000
      );
      if (detailRes.status === 200 && detailRes.data) {
        const combined = `${detailRes.data.mail_subject || ""} ${detailRes.data.mail_body || ""}`;
        const otp = ekstrakKodeOtp(combined);
        if (otp) return otp;
      }
    }
  }
  return null;
}

async function daftarSatuAkun(index, prefix, targetCode) {
  const displayName = `${prefix}-${randStr(6)}`;
  const generatedPassword = buatPasswordInternal();

  const mail = await buatEmailGuerrilla();

  await fetchWithRetry(
    `${AUTH_BASE}/ListOAuthProviders`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify({}),
    },
    1,
    800,
    6000
  );

  let inviteToken = null;
  if (targetCode) {
    const refRes = await fetchWithRetry(
      `${REF_SVC_BASE}/CaptureReferral`,
      {
        method: "POST",
        headers: { ...BASE_HEADERS, "connect-timeout-ms": "2000" },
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

  const startRes = await fetchWithRetry(
    `${AUTH_BASE}/StartEmailRegistration`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify({ email: mail.email }),
    },
    1,
    800,
    7000
  );

  if (startRes.status !== 200) {
    return {
      index,
      email: mail.email,
      displayName,
      success: false,
      step: "StartEmailRegistration",
      status: startRes.status,
      error: startRes.data,
    };
  }

  const code = await tungguOtpGuerrilla(mail.sidToken);
  if (!code) {
    return {
      index,
      email: mail.email,
      displayName,
      success: false,
      step: "OTP",
      error: "Kode belum masuk dalam batas waktu",
    };
  }

  const verifyRes = await fetchWithRetry(
    `${AUTH_BASE}/VerifyEmailRegistration`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify({ email: mail.email, code }),
    },
    1,
    800,
    7000
  );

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
      success: false,
      step: "VerifyEmailRegistration",
      status: verifyRes.status,
      error: verifyRes.data,
    };
  }

  const regPayload = {
    registrationTicket: ticket,
    password: generatedPassword,
    displayName,
    ...(inviteToken ? { referralContextToken: inviteToken } : {}),
  };

  const regRes = await fetchWithRetry(
    `${AUTH_BASE}/RegisterWithEmail`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify(regPayload),
    },
    1,
    800,
    7000
  );

  const ok = regRes.status === 200;
  return {
    index,
    email: mail.email,
    displayName,
    success: ok,
    step: "RegisterWithEmail",
    status: regRes.status,
    userId: ok ? (regRes.data?.user?.id || null) : null,
    error: ok ? null : regRes.data,
  };
}

async function jalankanBatch(targetCount, prefix, targetCode, mode) {
  const startedAt = new Date().toISOString();
  const accounts = [];

  for (let i = 1; i <= targetCount; i++) {
    try {
      const item = await daftarSatuAkun(i, prefix, targetCode);
      accounts.push(item);
    } catch (err) {
      accounts.push({
        index: i,
        email: null,
        displayName: `${prefix}-${randStr(6)}`,
        success: false,
        step: "Init",
        status: 0,
        userId: null,
        error: String(err),
      });
    }
    if (i < targetCount) {
      await sleep(JEDA_ANTAR_AKUN_MS);
    }
  }

  const successCount = accounts.filter((a) => a.success).length;
  const failedCount = targetCount - successCount;
  const addedBalance = successCount * BONUS_PER_SUCCESS;

  return {
    ok: successCount > 0,
    mode,
    code: targetCode,
    timestamp: startedAt,
    summary: {
      requestedCount: targetCount,
      successCount,
      failedCount,
      addedBalance,
    },
    accounts,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request) {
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
      const result = await jalankanBatch(FREE_LOCKED_COUNT, prefix, rawCode, "free");
      return jsonResponse(result, 200);
    }

    if (url.pathname === "/pro") {
      const parsedCount = Number(payload.count);
      const count = Number.isInteger(parsedCount) && parsedCount > 0
        ? Math.min(parsedCount, 100)
        : 10;
      const result = await jalankanBatch(count, prefix, rawCode, "pro");
      return jsonResponse(result, 200);
    }

    return jsonResponse({ error: "Endpoint tidak ditemukan" }, 404);
  },
};
