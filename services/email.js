import "dotenv/config";
import nodemailer from "nodemailer";

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GMAIL_REFRESH_TOKEN,
  EMAIL_FROM,
  EMAIL_HOST,
  EMAIL_PORT,
  EMAIL_USER,
  EMAIL_PASS,
} = process.env;

const useGmailApi = Boolean(
  GOOGLE_CLIENT_ID || GOOGLE_CLIENT_SECRET || GMAIL_REFRESH_TOKEN,
);
export const isEmailConfigured = useGmailApi
  ? Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GMAIL_REFRESH_TOKEN && EMAIL_FROM)
  : Boolean(EMAIL_USER && EMAIL_PASS);

const smtp = useGmailApi ? null : nodemailer.createTransport({
  host: EMAIL_HOST || "smtp.gmail.com",
  port: Number(EMAIL_PORT || 587),
  secure: Number(EMAIL_PORT) === 465,
  auth: { user: EMAIL_USER, pass: EMAIL_PASS },
});

const mime = nodemailer.createTransport({
  streamTransport: true,
  buffer: true,
  newline: "windows",
});

async function googleRequest(url, options, operation) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {
    throw new Error(`${operation} could not reach Google`);
  });
  if (response.ok) return response.json();

  const { error } = (await response.json().catch(() => null)) ?? {};
  const reason = typeof error === "string"
    ? error
    : error?.details?.find?.(
        (detail) => detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo",
      )?.reason ?? error?.errors?.[0]?.reason ?? error?.status;
  // Keep credentials, addresses, and Google response bodies out of the logs.
  const label = typeof reason === "string" && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(reason)
    ? `: ${reason}`
    : "";
  throw new Error(`${operation} failed (HTTP ${response.status}${label})`);
}

async function sendWithGmail(message) {
  const { access_token: accessToken } = await googleRequest(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        refresh_token: GMAIL_REFRESH_TOKEN,
        grant_type: "refresh_token",
      }),
    },
    "Gmail token refresh",
  );
  if (!accessToken) throw new Error("Google did not return an access token");

  const { message: rawMessage } = await mime.sendMail(message);
  return googleRequest(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw: rawMessage.toString("base64url") }),
    },
    "Gmail message send",
  );
}

export async function sendEmail(to, subject, html) {
  if (!isEmailConfigured) {
    if (process.env.NODE_ENV === "test")
      return { message: "Test delivery suppressed" };
    throw new Error("Email delivery is not configured");
  }

  const message = { from: EMAIL_FROM || EMAIL_USER, to, subject, html };
  return useGmailApi ? sendWithGmail(message) : smtp.sendMail(message);
}
