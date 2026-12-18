import { escapeHtml } from '../utils'
import { BUSINESS_LEGAL, CONTACT_INFO } from '../constants'

const BUSINESS_LEGAL_LINE = escapeHtml(`${BUSINESS_LEGAL.siteName} · ${BUSINESS_LEGAL.vatStatus} ${BUSINESS_LEGAL.vatNumber}`)

interface LockerReadyEmailProps {
  orderNumber: number
  firstName: string
  /** מספר הלוקר — שם המנעול ב-TTLock בזמן השיוך */
  lockerNumber: number
  /** קוד הפתיחה. נשלח ללקוח בגוף המייל בלבד, לעולם לא בשורת הנושא ולא בלוג */
  code: string
  /** «72 שעות» / «6 שעות (לשימוש אחד)» — אותו ניסוח בדיוק כמו בוואטסאפ */
  validUntil: string
  /** מועד הסיום המדויק «d/m H:M», שעון ישראל — בסוגריים אחרי המשך */
  validUntilExact: string
}

/**
 * TICKET-047 — «ההזמנה מחכה בלוקר»: מספר הלוקר, הקוד, והמשך שבו הוא תקף.
 *
 * המשך מוביל ולא התאריך (החלטת משתמש, 18.12.2026) — «הקוד תקף ל-72 שעות מרגע
 * קבלת ההודעה» — ומועד הסיום המדויק בא אחריו בסוגריים, כי מייל נקרא גם באיחור
 * ואז המשך לבדו מטעה. אין במייל שעות פתיחה: לעסק אין שעות קבועות (TICKET-047 §2).
 */
export function LockerReadyEmail({
  orderNumber,
  firstName,
  lockerNumber,
  code,
  validUntil,
  validUntilExact,
}: LockerReadyEmailProps) {
  const locker = escapeHtml(String(lockerNumber))
  return `
<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ההזמנה מחכה לך בלוקר</title>
  <style>
    body {
      font-family: 'Heebo', Arial, sans-serif;
      background-color: #f3f4f6;
      margin: 0;
      padding: 20px;
      direction: rtl;
    }
    .container {
      max-width: 600px;
      margin: 0 auto;
      background-color: #ffffff;
      border-radius: 8px;
      overflow: hidden;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }
    .header {
      background: linear-gradient(135deg, #7B2D8E 0%, #FDB913 100%);
      color: #ffffff;
      padding: 30px 20px;
      text-align: center;
    }
    .header h1 {
      margin: 0;
      font-size: 28px;
      font-weight: bold;
    }
    .content {
      padding: 30px 20px;
    }
    .order-number {
      background-color: #7B2D8E;
      color: #ffffff;
      font-size: 20px;
      font-weight: bold;
      padding: 15px;
      text-align: center;
      border-radius: 8px;
      margin-bottom: 20px;
    }
    .code-box {
      background-color: #FEF3C7;
      border: 2px solid #FDB913;
      border-radius: 12px;
      padding: 20px;
      text-align: center;
      margin: 20px 0;
    }
    .code-label {
      color: #6B7280;
      font-size: 14px;
      margin-bottom: 8px;
    }
    .code-value {
      color: #1A1A2E;
      font-size: 34px;
      font-weight: bold;
      letter-spacing: 6px;
      /* בידוד מכוון של רצף ספרות ארוך בתוך פסקה עברית — לא תיקון להיפוך שנצפה. */
      direction: ltr;
      unicode-bidi: isolate;
    }
    .steps {
      background-color: #f9fafb;
      border-radius: 8px;
      padding: 20px;
      margin: 20px 0;
      color: #1A1A2E;
      line-height: 1.9;
    }
    .steps ol {
      margin: 0;
      padding-right: 20px;
    }
    .address {
      border-right: 4px solid #7B2D8E;
      padding: 12px 15px;
      margin: 20px 0;
      color: #1A1A2E;
    }
    .footer {
      background-color: #1A1A2E;
      color: #ffffff;
      padding: 20px;
      text-align: center;
      font-size: 14px;
    }
    .footer a {
      color: #FDB913;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>📦 ההזמנה מחכה לך בלוקר ${locker}</h1>
      <p>אפשר לאסוף בלי לתאם מראש</p>
    </div>

    <div class="content">
      <div class="order-number">
        הזמנה מספר: #${escapeHtml(String(orderNumber))}
      </div>

      <p style="font-size: 16px;"><strong>שלום ${escapeHtml(firstName)},</strong></p>
      <p style="font-size: 16px;">ההזמנה שלך ממתינה ב<strong>לוקר ${locker}</strong>. זה הקוד שפותח אותו:</p>

      <div class="code-box">
        <div class="code-label">קוד פתיחה ללוקר ${locker}</div>
        <div class="code-value">${escapeHtml(code)}</div>
      </div>

      <p style="font-size: 16px; text-align: center;">
        הקוד תקף ל-${escapeHtml(validUntil)} מרגע קבלת ההודעה (עד ${escapeHtml(validUntilExact)}).
      </p>

      <div class="steps">
        <strong>איך אוספים:</strong>
        <ol>
          <li>מקלידים את הקוד על המנעול של לוקר ${locker}</li>
          <li>לוקחים את ההזמנה</li>
          <li>סוגרים את המנעול</li>
        </ol>
      </div>

      <div class="address">
        <strong>כתובת:</strong><br>
        ${escapeHtml(CONTACT_INFO.address)}
      </div>
    </div>

    <div class="footer">
      <p>יש שאלות? צרו קשר:</p>
      <p>
        <a href="mailto:badfos2002@gmail.com">badfos2002@gmail.com</a> |
        <a href="tel:0559885954">055-988-5954</a>
      </p>
      <p style="margin-top: 15px; font-size: 12px; color: #9CA3AF;">
        בדפוס - הדפסת חולצות בעיצוב אישי<br>
        ${BUSINESS_LEGAL_LINE}<br>
        badfos.co.il
      </p>
    </div>
  </div>
</body>
</html>
`
}
