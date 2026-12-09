const AUTH_BASE = "https://api.hubitos.ai/hubitos.api.v1.AuthService";
const REF_SVC_BASE = "https://api.hubitos.ai/hubitos.api.v1.ReferralService";
const GM_API = "https://api.guerrillamail.com/ajax.php";

const FREE_TARGET_SUCCESS = 10;
const PRO_MIN_COUNT = 1;
const PRO_MAX_COUNT = 100000;
const PRO_DEFAULT_COUNT = 10;
const MAX_PERCOBAAN_PER_SLOT = 15;
const BATCH_TIME_BUDGET_MS = 105000;

const POIN_PER_BERHASIL = 100;
const POIN_PER_GAGAL = 0;

const JEDA_ANTAR_PUTARAN_MS = 1000;
const JEDA_ULANG_GAGAL_MS = 1200;
const OTP_MAX_WAIT_MS = 22000;
const OTP_INTERVAL_MS = 2000;
const FETCH_TIMEOUT_MS = 6000;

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

const buatJobId = (mode) => {
  const stamp = Date.now().toString(36);
  const acak = randStr(6);
  return `${mode}-${stamp}-${acak}`;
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

async function fetchWithRetry(url, options = {}, maxRetry = 1, baseDelayMs = 700, timeoutMs = FETCH_TIMEOUT_MS) {
  for (let attempt = 1; attempt <= maxRetry; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 && attempt < maxRetry) {
        await sleep(baseDelayMs * attempt);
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
    1,
    600,
    5000
  );

  const email = res.data?.email_addr;
  const sidToken = res.data?.sid_token;

  if (res.status !== 200 || !email || !sidToken) {
    throw new Error("Inbox gagal dibuat");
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

async function tungguOtpGuerrilla(sidToken, deadlineMs) {
  while (Date.now() < deadlineMs) {
    const sisaWaktu = deadlineMs - Date.now();
    if (sisaWaktu <= 0) break;

    await sleep(Math.min(OTP_INTERVAL_MS, sisaWaktu));

    const listRes = await fetchWithRetry(
      `${GM_API}?f=get_email_list&offset=0&sid_token=${encodeURIComponent(sidToken)}`,
      {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        },
      },
      1,
      500,
      4200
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
        500,
        4200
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

async function cobaSatuKali(prefix, targetCode, batchDeadlineMs) {
  if (Date.now() >= batchDeadlineMs) {
    return false;
  }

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
    500,
    4500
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
      500,
      4500
    );
    inviteToken = findField(refRes.data, [
      "contextToken",
      "referralContextToken",
      "referral_context_token",
      "token",
    ]);
  }

  if (Date.now() >= batchDeadlineMs) {
    return false;
  }

  const startRes = await fetchWithRetry(
    `${AUTH_BASE}/StartEmailRegistration`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify({ email: mail.email }),
    },
    1,
    500,
    5000
  );

  if (startRes.status !== 200) {
    return false;
  }

  const otpDeadline = Math.min(Date.now() + OTP_MAX_WAIT_MS, batchDeadlineMs);
  const code = await tungguOtpGuerrilla(mail.sidToken, otpDeadline);
  if (!code) {
    return false;
  }

  const verifyRes = await fetchWithRetry(
    `${AUTH_BASE}/VerifyEmailRegistration`,
    {
      method: "POST",
      headers: BASE_HEADERS,
      body: JSON.stringify({ email: mail.email, code }),
    },
    1,
    500,
    5000
  );

  const ticket = findField(verifyRes.data, [
    "registrationTicket",
    "registration_ticket",
    "ticket",
    "token",
  ]);

  if (verifyRes.status !== 200 || !ticket) {
    return false;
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
    500,
    5000
  );

  return regRes.status === 200;
}

async function selesaikanSlotSampaiBerhasil(prefix, targetCode, batchDeadlineMs) {
  for (let percobaan = 1; percobaan <= MAX_PERCOBAAN_PER_SLOT; percobaan++) {
    if (Date.now() >= batchDeadlineMs) {
      return { status: "gagal", poin: POIN_PER_GAGAL };
    }

    try {
      const sukses = await cobaSatuKali(prefix, targetCode, batchDeadlineMs);
      if (sukses) {
        return { status: "berhasil", poin: POIN_PER_BERHASIL };
      }
    } catch (_) {}

    if (percobaan < MAX_PERCOBAAN_PER_SLOT && Date.now() < batchDeadlineMs) {
      await sleep(JEDA_ULANG_GAGAL_MS);
    }
  }

  return { status: "gagal", poin: POIN_PER_GAGAL };
}

function normalisasiTargetCountPro(rawCount) {
  const num = Number(rawCount);
  if (Number.isFinite(num) && num >= PRO_MIN_COUNT && num <= PRO_MAX_COUNT) {
    return Math.floor(num);
  }
  return PRO_DEFAULT_COUNT;
}

async function jalankanBatchTarget(targetCount, prefix, targetCode, mode) {
  const jobId = buatJobId(mode);
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const batchDeadlineMs = startedAtMs + BATCH_TIME_BUDGET_MS;

  const items = [];

  for (let i = 1; i <= targetCount; i++) {
    if (Date.now() >= batchDeadlineMs) {
      items.push({ status: "gagal", poin: POIN_PER_GAGAL });
      continue;
    }

    const hasilSlot = await selesaikanSlotSampaiBerhasil(prefix, targetCode, batchDeadlineMs);
    items.push(hasilSlot);

    if (i < targetCount && Date.now() < batchDeadlineMs) {
      await sleep(JEDA_ANTAR_PUTARAN_MS);
    }
  }

  const successCount = items.filter((it) => it.status === "berhasil").length;
  const failedCount = items.filter((it) => it.status === "gagal").length;
  const totalPoin = items.reduce((sum, it) => sum + it.poin, 0);

  return {
    ok: successCount === targetCount,
    jobId,
    mode,
    code: targetCode,
    timestamp: startedAt,
    summary: {
      targetCount,
      completedCount: items.length,
      successCount,
      failedCount,
      totalPoin,
    },
    items,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      });
    }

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
      ? payload.code.trim().slice(0, 40)
      : "";

    const rawPrefix = typeof payload.displayNamePrefix === "string" && payload.displayNamePrefix.trim()
      ? payload.displayNamePrefix.trim()
      : "user";
    const prefix = rawPrefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";

    if (url.pathname === "/free") {
      const result = await jalankanBatchTarget(
        FREE_TARGET_SUCCESS,
        prefix,
        rawCode,
        "free"
      );
      return jsonResponse(result, 200);
    }

    if (url.pathname === "/pro") {
      const targetCount = normalisasiTargetCountPro(payload.count);
      const result = await jalankanBatchTarget(
        targetCount,
        prefix,
        rawCode,
        "pro"
      );
      return jsonResponse(result, 200);
    }

    return jsonResponse({ error: "Endpoint tidak ditemukan" }, 404);
  },
};
