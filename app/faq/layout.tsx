import { Metadata } from 'next'

const faqs = [
  {
    question: 'איך עובד תהליך עיצוב החולצה?',
    answer: 'התהליך פשוט מאוד - נכנסים למעצב, בוחרים סוג חולצה וצבע, מעלים תמונה או עיצוב, בוחרים מידות וכמויות, ומקבלים תצוגה מקדימה מדויקת של איך החולצה תיראה. אחר כך פשוט מוסיפים לעגלה ומשלמים.',
  },
  {
    question: 'באילו סוגי קבצים ניתן להשתמש?',
    answer: 'ניתן להעלות קבצי תמונה בפורמטים: JPG, PNG, GIF. המערכת תומכת בקבצים עד 10MB. מומלץ להעלות תמונות באיכות גבוהה (לפחות 300 DPI) לתוצאות הטובות ביותר.',
  },
  {
    question: 'כמה זמן לוקח למשלוח להגיע?',
    answer: 'זמן המשלוח הוא 3-7 ימי עסקים לכל הארץ. לאזורי יהודה ושומרון עד 12 ימי עסקים. ניתן גם לבחור באיסוף עצמי חינם מהסניף שלנו בראשון לציון. לאחר ההזמנה תקבלו מייל עם פרטי המעקב.',
  },
  {
    question: 'מהי מדיניות ההחזרות?',
    answer: 'מכיוון שכל חולצה מודפסת בעיצוב אישי ייחודי, לא ניתן להחזיר מוצרים אלא אם כן יש פגם בהדפסה או בבד. במקרה של פגם, אנא צרו קשר תוך 7 ימים מקבלת המוצר ואנו נטפל בהחלפה בהקדם.',
  },
  {
    question: 'האם יש הנחה להזמנות גדולות?',
    answer: 'כן! בהזמנות כמות גדולות ניתנת הנחה אוטומטית, ובנוסף יש חבילות מיוחדות להזמנות גדולות — ניתן לראות אותן בעמוד החבילות והמבצעים.',
  },
]

export const metadata: Metadata = {
  alternates: { canonical: '/faq' },
  title: 'שאלות נפוצות | בדפוס',
  description: 'תשובות לשאלות נפוצות על הדפסת חולצות בעיצוב אישי - מחירים, זמני אספקה, סוגי בדים, מינימום הזמנה ועוד.',
  keywords: 'שאלות נפוצות הדפסת חולצות, מחיר הדפסת חולצה, זמן אספקה חולצות, איכות הדפסה',
  openGraph: {
    title: 'שאלות נפוצות | בדפוס',
    description: 'תשובות לשאלות נפוצות על הדפסת חולצות בעיצוב אישי',
    url: 'https://badfos.co.il/faq',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: 'https://badfos.co.il/logo.png', width: 512, height: 512, alt: 'בדפוס - שאלות נפוצות' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'שאלות נפוצות | בדפוס',
    description: 'תשובות לשאלות נפוצות על הדפסת חולצות בעיצוב אישי',
    images: ['https://badfos.co.il/logo.png'],
  },
}

export default function FaqLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: faqs.map((faq) => ({
              '@type': 'Question',
              name: faq.question,
              acceptedAnswer: {
                '@type': 'Answer',
                text: faq.answer,
              },
            })),
          }),
        }}
      />
      {children}
    </>
  )
}
