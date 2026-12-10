// 인증번호 발송: 이메일(SMTP, nodemailer)과 문자(CoolSMS/Solapi).
// 환경 변수·문구는 g-pass.site 운영본(Connect-pass mail.service.ts, sms.service.ts)과 같다.
// 설정이 없으면 보내지 않고 false를 돌려준다(호출 쪽이 개발용 인증번호 응답 여부를 정한다).
import { createHmac, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";

const PURPOSE_LABEL = { register: "회원가입", login: "로그인", reset_password: "비밀번호 재설정", reset_pin: "간편번호 재설정", link_phone: "휴대폰 연결" };

// ---------- 이메일 ----------
const smtp = {
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT ?? 465),
  user: process.env.SMTP_USER,
  pass: process.env.SMTP_PASS,
};
const mailFrom = process.env.MAIL_FROM || (smtp.user ? `G-PASS <${smtp.user}>` : "G-PASS <no-reply@g-pass.site>");
const transporter = smtp.host && smtp.user && smtp.pass
  ? nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.port === 465, auth: { user: smtp.user, pass: smtp.pass } })
  : null;
if (!transporter) process.stdout.write("[메일] SMTP 미설정 — 인증번호 메일을 보내지 않습니다\n");

function mailHtml(label, code, minutes) {
  return `<!doctype html>
<html lang="ko"><body style="margin:0;background:#f4f5f7;padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo',sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.06);">
    <tr><td style="background:#1a73e8;padding:20px 28px;"><span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:.5px;">G-PASS</span></td></tr>
    <tr><td style="padding:32px 28px 8px;"><p style="margin:0;color:#111;font-size:16px;font-weight:600;">${label} 인증번호</p>
      <p style="margin:8px 0 0;color:#666;font-size:13px;line-height:1.5;">아래 인증번호를 입력해 주세요. 유효시간은 <b>${minutes}분</b>입니다.</p></td></tr>
    <tr><td align="center" style="padding:20px 28px 8px;"><div style="display:inline-block;background:#f1f5ff;border:1px solid #d6e2ff;border-radius:12px;padding:16px 28px;">
      <span style="font-size:32px;font-weight:800;letter-spacing:10px;color:#1a73e8;font-family:'SF Mono',Menlo,monospace;">${code}</span></div></td></tr>
    <tr><td style="padding:16px 28px 32px;"><p style="margin:0;color:#999;font-size:12px;line-height:1.6;">본인이 요청하지 않았다면 이 메일을 무시하셔도 됩니다. 인증번호는 타인에게 절대 공유하지 마세요.</p></td></tr>
  </table>
</body></html>`;
}

export async function sendMailOtp(to, code, purpose, ttlSeconds) {
  if (!transporter) return false;
  const label = PURPOSE_LABEL[purpose] ?? "인증";
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  try {
    await transporter.sendMail({
      from: mailFrom,
      to,
      subject: `[G-PASS] ${label} 인증번호 ${code}`,
      text: `G-PASS ${label} 인증번호는 ${code} 입니다. ${minutes}분 이내에 입력해 주세요.\n본인이 요청하지 않았다면 이 메일을 무시하세요.`,
      html: mailHtml(label, code, minutes),
    });
    return true;
  } catch (error) {
    process.stderr.write(`[메일] 발송 실패 → ${to}: ${error.message}\n`);
    return false;
  }
}

// ---------- 문자 ----------
const sms = {
  provider: (process.env.SMS_PROVIDER || "").toLowerCase().trim(),
  sender: (process.env.SMS_SENDER || "").replace(/[^0-9]/gu, ""),
  key: process.env.COOLSMS_API_KEY || "",
  secret: process.env.COOLSMS_API_SECRET || "",
};
export const smsEnabled = sms.provider === "coolsms" ? Boolean(sms.key && sms.secret && sms.sender) : false;
if (!smsEnabled) process.stdout.write("[문자] SMS 미설정 — 인증번호 문자를 보내지 않습니다\n");

// +82 국제 표기 → 국내 표기(01012345678)
const toKrLocal = (phone) => {
  const digits = phone.replace(/[^0-9]/gu, "");
  return digits.startsWith("82") ? `0${digits.slice(2)}` : digits;
};

async function sendViaCoolsms(to, text) {
  const date = new Date().toISOString();
  const salt = randomBytes(32).toString("hex");
  const signature = createHmac("sha256", sms.secret).update(date + salt).digest("hex");
  // 공급자 지연이 가입·로그인 요청을 붙잡지 않도록 8초에서 끊는다.
  const response = await fetch("https://api.solapi.com/messages/v4/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `HMAC-SHA256 apiKey=${sms.key}, date=${date}, salt=${salt}, signature=${signature}`,
    },
    body: JSON.stringify({ message: { to: toKrLocal(to), from: sms.sender, text } }),
    signal: AbortSignal.timeout(8000),
  });
  const bodyText = await response.text();
  if (!response.ok) throw new Error(`CoolSMS ${response.status}: ${bodyText.slice(0, 300)}`);
  let body = {};
  try { body = JSON.parse(bodyText); } catch { /* 상태 코드로 판단 */ }
  if (body?.statusCode && body.statusCode !== "2000") throw new Error(`CoolSMS 발송 거부 ${body.statusCode} ${body.statusMessage ?? ""}`);
}

export async function sendSmsOtp(to, code, purpose, ttlSeconds) {
  if (!smsEnabled) return false;
  const label = PURPOSE_LABEL[purpose] ?? "인증";
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  try {
    await sendViaCoolsms(to, `[G-PASS] ${label} 인증번호 ${code} (${minutes}분 이내 입력)`);
    return true;
  } catch (error) {
    process.stderr.write(`[문자] 발송 실패 → ${to}: ${error.message}\n`);
    return false;
  }
}
