import nodemailer from "nodemailer";
import { Resend } from "resend";

interface SentEmailRecord {
  to: string;
  subject: string;
  html: string;
  text?: string;
  date: Date;
}

// In-memory capture for automated testing and local debugging
const sentEmailsStore: SentEmailRecord[] = [];

export function getSentEmailsForTesting(): SentEmailRecord[] {
  return [...sentEmailsStore];
}

export function clearSentEmailsForTesting(): void {
  sentEmailsStore.length = 0;
}

function getFrontendUrl(): string {
  const url = process.env.FRONTEND_URL || "http://localhost:3000";
  // If multiple URLs separated by comma, take the first one
  return url.split(",")[0].trim().replace(/\/+$/, "");
}

// Lazy-initialized Resend client
let resendClient: Resend | null = null;
function getResendClient(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return null;
  if (!resendClient) {
    resendClient = new Resend(apiKey);
  }
  return resendClient;
}

function createSmtpTransporter() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
}: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<boolean> {
  sentEmailsStore.push({ to, subject, html, text, date: new Date() });

  if (process.env.NODE_ENV === "test") {
    return true;
  }

  const from =
    process.env.EMAIL_FROM ||
    process.env.RESEND_FROM ||
    process.env.SMTP_FROM ||
    "منصة نظامها <no-reply@alshariyaa.com>";

  // 1. Primary provider: Resend (Best deliverability & modern API)
  const resend = getResendClient();
  if (resend) {
    try {
      const response = await resend.emails.send({
        from,
        to: [to],
        subject,
        html,
        text: text || html.replace(/<[^>]*>/g, ""),
      });

      if (response.error) {
        console.error("[EmailService:Resend] Error sending email:", response.error);
        return false;
      }

      console.log(`[EmailService:Resend] Email sent successfully to ${to} (ID: ${response.data?.id})`);
      return true;
    } catch (err) {
      console.error("[EmailService:Resend] Exception sending email:", err);
      return false;
    }
  }

  // 2. Secondary fallback: SMTP / Nodemailer
  const transporter = createSmtpTransporter();
  if (transporter) {
    try {
      await transporter.sendMail({
        from,
        to,
        subject,
        html,
        text: text || html.replace(/<[^>]*>/g, ""),
      });
      console.log(`[EmailService:SMTP] Email sent successfully to ${to}`);
      return true;
    } catch (error) {
      console.error("[EmailService:SMTP] Failed to send email via SMTP:", error);
      return false;
    }
  }

  // 3. Development Fallback: No API key or SMTP provided
  const match = html.match(/href="([^"]+)"/);
  const actionLink = match ? match[1] : null;

  console.log(`\n================== [EmailService: Local Fallback] ==================`);
  console.log(`To: ${to}`);
  console.log(`From: ${from}`);
  console.log(`Subject: ${subject}`);
  if (actionLink) {
    console.log(`🔗 Link for manual testing:\n${actionLink}`);
  }
  console.log(`ℹ️ To send real emails, set RESEND_API_KEY in your .env file.`);
  console.log(`====================================================================\n`);

  return true;
}

/**
 * Send activation email for a new teacher account
 */
export async function sendTeacherActivationEmail({
  email,
  name,
  token,
}: {
  email: string;
  name: string;
  token: string;
}): Promise<boolean> {
  const frontendUrl = getFrontendUrl();
  const activationUrl = `${frontendUrl}/auth/activate?token=${encodeURIComponent(
    token
  )}`;

  const subject = "🎉 مرحباً بك في نظامها — تفعيل حسابك وتعيين كلمة المرور";
  const html = `
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b; direction: rtl; }
        .card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 12px; padding: 32px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }
        .logo { text-align: center; margin-bottom: 24px; font-size: 28px; font-weight: 800; color: #0d9488; }
        .title { font-size: 20px; font-weight: 700; color: #0f172a; margin-bottom: 16px; text-align: center; }
        .content { font-size: 15px; line-height: 1.8; color: #334155; margin-bottom: 24px; }
        .btn-wrapper { text-align: center; margin: 32px 0; }
        .btn { display: inline-block; background-color: #0d9488; color: #ffffff !important; text-decoration: none; padding: 14px 32px; border-radius: 8px; font-weight: 700; font-size: 16px; box-shadow: 0 2px 4px rgba(13,148,136,0.25); }
        .btn:hover { background-color: #0f766e; }
        .note { font-size: 13px; color: #64748b; background-color: #f1f5f9; padding: 16px; border-radius: 8px; line-height: 1.6; border-right: 4px solid #0d9488; margin-top: 24px; }
        .footer { font-size: 12px; color: #94a3b8; text-align: center; margin-top: 32px; }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="logo">نظامها • Nazamha</div>
        <div class="title">تم تفعيل اشتراكك بنجاح! 🚀</div>
        <div class="content">
          مرحباً <strong>${name || "معلمنا الفاضل"}</strong>،<br /><br />
          شكراً لانضمامك إلى منصة <strong>نظامها</strong> لإدارة المجموعات والطلاب.
          لقد تمت معالجة عملية الشراء وتفعيل اشتراكك بنجاح.
          <br /><br />
          لإكمال إعداد حسابك والبدء في استخدامه فوراً، يرجى الضغط على الرابط التالي لإنشاء كلمة المرور الخاصة بك وتفعيل الحساب:
        </div>
        <div class="btn-wrapper">
          <a href="${activationUrl}" class="btn" target="_blank">تفعيل الحساب وتعيين كلمة المرور</a>
        </div>
        <div class="note">
          🔒 <strong>تنبيه أمني هام:</strong>
          <br />
          • هذا الرابط صالح للاستخدام مرة واحدة وينتهي تلقائياً بعد 24 ساعة.
          <br />
          • لا تشارك هذا الرابط مع أي شخص آخر.
          <br />
          • منصة نظامها لن تطلب منك كلمة المرور أو أي بيانات بنكية عبر البريد الإلكتروني.
        </div>
        <div class="footer">
          إذا لم تكن قد قمت بشراء اشتراك نظامها، يرجى تجاهل هذه الرسالة.
          <br />
          © ${new Date().getFullYear()} نظامها. جميع الحقوق محفوظة.
        </div>
      </div>
    </body>
    </html>
  `;

  return sendEmail({ to: email, subject, html });
}

/**
 * Send subscription link verification email for existing teacher account
 */
export async function sendLinkSubscriptionEmail({
  email,
  name,
  token,
}: {
  email: string;
  name: string;
  token: string;
}): Promise<boolean> {
  const frontendUrl = getFrontendUrl();
  const linkUrl = `${frontendUrl}/auth/link-subscription?token=${encodeURIComponent(
    token
  )}`;

  const subject = "🔗 تأكيد ربط اشتراكك الجديد بحسابك في نظامها";
  const html = `
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b; direction: rtl; }
        .card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 12px; padding: 32px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }
        .logo { text-align: center; margin-bottom: 24px; font-size: 28px; font-weight: 800; color: #0d9488; }
        .title { font-size: 20px; font-weight: 700; color: #0f172a; margin-bottom: 16px; text-align: center; }
        .content { font-size: 15px; line-height: 1.8; color: #334155; margin-bottom: 24px; }
        .btn-wrapper { text-align: center; margin: 32px 0; }
        .btn { display: inline-block; background-color: #0d9488; color: #ffffff !important; text-decoration: none; padding: 14px 32px; border-radius: 8px; font-weight: 700; font-size: 16px; box-shadow: 0 2px 4px rgba(13,148,136,0.25); }
        .btn:hover { background-color: #0f766e; }
        .note { font-size: 13px; color: #64748b; background-color: #f1f5f9; padding: 16px; border-radius: 8px; line-height: 1.6; border-right: 4px solid #0d9488; margin-top: 24px; }
        .footer { font-size: 12px; color: #94a3b8; text-align: center; margin-top: 32px; }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="logo">نظامها • Nazamha</div>
        <div class="title">ربط الاشتراك الجديد بحسابك 🔗</div>
        <div class="content">
          مرحباً <strong>${name || "معلمنا الفاضل"}</strong>،<br /><br />
          لقد لاحظنا قيامك بشراء اشتراك جديد في <strong>نظامها</strong> باستخدام هذا البريد الإلكتروني.
          وحيث أن لديك حساباً مسجلاً بالفعل، وحفاظاً على أمان بياناتك، فإننا نطلب تأكيد ملكيتك للبريد الإلكتروني قبل ربط الاشتراك بحسابك.
          <br /><br />
          لتأكيد الربط وتفعيل الاشتراك على حسابك الحالي فوراً، يرجى الضغط على الزر التالي:
        </div>
        <div class="btn-wrapper">
          <a href="${linkUrl}" class="btn" target="_blank">تأكيد ربط الاشتراك بالحساب</a>
        </div>
        <div class="note">
          🔒 <strong>تنبيه أمان:</strong>
          <br />
          • لن يتم تعديل كلمة المرور أو أي بيانات خاصة بحسابك الحالي.
          <br />
          • هذا الرابط صالح لمدة 24 ساعة فقط.
          <br />
          • إذا لم تكن قد قمت بشراء هذا الاشتراك، يرجى تجاهل الرسالة والتواصل معنا فوراً.
        </div>
        <div class="footer">
          © ${new Date().getFullYear()} نظامها. جميع الحقوق محفوظة.
        </div>
      </div>
    </body>
    </html>
  `;

  return sendEmail({ to: email, subject, html });
}
