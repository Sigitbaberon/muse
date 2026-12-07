const AUTH_BASE = "https://api.hubitos.ai/hubitos.api.v1.AuthService";
const REF_SVC_BASE = "https://api.hubitos.ai/hubitos.api.v1.ReferralService";

const MAIL_PROVIDERS = [
  "https://api.mail.gw",
  "https://api.mail.tm",
];

const FREE_LOCKED_COUNT = 10;
const JEDA_ANTAR_AKUN_MS = 2000;
const OTP_MAX_WAIT_MS = 20000;
const OTP_INTERVAL_MS = 2000;
const FETCH_TIMEOUT_MS = 8000;

const DEFAULT_DEVICE_TOKEN =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJodWJpdG9zIiwic3ViIjoiMjEyOTYwOTQ2NDYwNzY3ODQ2NCIsImF1ZCI6WyJodWJpdG9zLWRldmljZSJdLCJleHAiOjE4MjgxMDk0MzcsIm5iZiI6MTc5NjU3MzQzNywiaWF0IjoxNzk2NTczNDM3fQ._fRuNgpLV2GpfXrkLLdC9kqxKgVFJCPYIHAh_RMi1Mc";

const DEFAULT_FALLBACK_TOKEN =
  "DSlRSb7CqIb3SlHD8nJVq9jQ6lFpN1QbHkEXvmuPAIM";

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

async function cobaBuatInboxDiProvider(mailBase) {
  const secretKey = `${randStr(12)}_${randStr(8)}`;
  const domRes = await fetchWithRetry(
    `${mailBase}/domains`,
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

  const list = Array.isArray(domRes.data) ? domRes.data : domRes.data?.["hydra:member"];
  if (domRes.status !== 200 || !Array.isArray(list) || list.length === 0 || !list[0]?.domain) {
    return {
      ok: false,
      provider: mailBase,
      stage: "domains",
      status: domRes.status,
      detail: domRes.data,
    };
  }

  const domain = list[0].domain;
  let lastAcc = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const username = randStr(10);
    const email = `${username}@${domain}`;

    const acc = await fetchWithRetry(
      `${mailBase}/accounts`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ address: email, secret: secretKey }),
      },
      1,
      800,
      7000
    );
    lastAcc = acc;

    if (acc.status === 200 || acc.status === 201) {
      await sleep(400);
      const tok = await fetchWithRetry(
        `${mailBase}/token`,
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
        return {
          ok: true,
          mailBase,
          email,
          username,
          mailToken: token,
        };
      }
      return {
        ok: false,
        provider: mailBase,
        stage: "token",
        status: tok.status,
        detail: tok.data,
      };
    }

    await sleep(acc.status === 429 ? 2000 : 800 * attempt);
  }

  return {
    ok: false,
    provider: mailBase,
    stage: "accounts",
    status: lastAcc?.status ?? 0,
    detail: lastAcc?.data ?? null,
  };
}

async function buatInboxSementara(env) {
  const providers = env.MAIL_API_BASE
    ? [env.MAIL_API_BASE.replace(/\/+$/, ""), ...MAIL_PROVIDERS]
    : MAIL_PROVIDERS;

  const uniqueProviders = [...new Set(providers)];
  const logs = [];

  for (const base of uniqueProviders) {
    const res = await cobaBuatInboxDiProvider(base);
    if (res.ok) return res;
    logs.push(res);
  }

  throw new Error(`Gagal membuat inbox sementara: ${JSON.stringify(logs)}`);
}

function ekstrakKodeOtp(text) {
  const clean = text.replace(/<[^>]+>/g, " ");
  const labeled = clean.match(/(?:code|otp|verification|verify|kode)[:\s#-]*(\d{4,8})\b/i);
  if (labeled) return labeled[1];
  const standalone = clean.match(/\b(\d{6})\b/) || clean.match(/\b(\d{4,8})\b/);
  return standalone ? standalone[1] : null;
}

async function tungguOtpInbox(mailBase, mailToken, maxWaitMs = OTP_MAX_WAIT_MS, intervalMs = OTP_INTERVAL_MS) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    await sleep(intervalMs);
    const listRes = await fetchWithRetry(
      `${mailBase}/messages`,
      {
        headers: { Authorization: `Bearer ${mailToken}`, Accept: "application/json" },
      },
      1,
      800,
      6000
    );
    const msgs = Array.isArray(listRes.data) ? listRes.data : listRes.data?.["hydra:member"];
    if (listRes.status === 200 && Array.isArray(msgs) && msgs.length > 0) {
      const msgId = msgs[0].id;
      const detailRes = await fetchWithRetry(
        `${mailBase}/messages/${msgId}`,
        {
          headers: { Authorization: `Bearer ${mailToken}`, Accept: "application/json" },
        },
        1,
        800,
        6000
      );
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
  const deviceToken = env.HUBITOS_DEVICE_TOKEN || DEFAULT_DEVICE_TOKEN;
  const fallbackToken = env.HUBITOS_FALLBACK_TOKEN || DEFAULT_FALLBACK_TOKEN;

  const mail = await buatInboxSementara(env);

  const headers = {
    ...BASE_HEADERS,
    ...(deviceToken ? { "x-device-token": deviceToken } : {}),
  };

  // 1. ListOAuthProviders
  await fetchWithRetry(
    `${AUTH_BASE}/ListOAuthProviders`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    },
    1,
    800,
    6000
  );

  // 2. CaptureReferral menggunakan kode dari JSON ("code")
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

  // 3. StartEmailRegistration
  const startRes = await fetchWithRetry(
    `${AUTH_BASE}/StartEmailRegistration`,
    {
      method: "POST",
      headers,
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
      ok: false,
      step: "StartEmailRegistration",
      status: startRes.status,
      error: startRes.data,
    };
  }

  // 4. Tunggu OTP & VerifyEmailRegistration
  const code = await tungguOtpInbox(mail.mailBase, mail.mailToken);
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

  const verifyRes = await fetchWithRetry(
    `${AUTH_BASE}/VerifyEmailRegistration`,
    {
      method: "POST",
      headers,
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
      ok: false,
      step: "VerifyEmailRegistration",
      status: verifyRes.status,
      error: verifyRes.data,
    };
  }

  // 5. RegisterWithEmail (tanpa field password di JSON payload)
  const regPayload = {
    registrationTicket: ticket,
    displayName,
    ...(inviteToken ? { referralContextToken: inviteToken } : {}),
  };

  const regRes = await fetchWithRetry(
    `${AUTH_BASE}/RegisterWithEmail`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(regPayload),
    },
    1,
    800,
    7000
  );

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
