'use client'

import { useState, useEffect } from 'react'
import { Save, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db } from '@/lib/firebase'

const HOMEPAGE_DEFAULTS: Record<string, string> = {
  // Hero
  hero_badge: 'עיצובים אישיים ייחודיים',
  hero_title1: 'הפכו את הרעיונות שלכם',
  hero_title2: 'לבגדים מדהימים',
  hero_subtitle: 'דיוק • איכות • מיתוג',
  hero_desc1: 'במקום אחד - העלה תמונה, בחר עיצוב, וקבל',
  hero_desc2: 'חולצה איכותית עם הדיזיין האישי שלך.',
  hero_ctaText: 'התחילו לעצב',
  // «מהדפוס שלנו» — the key kept its old `why_` name on purpose: it is the address
  // HomePrintsSection reads, and renaming it here would orphan every document the
  // owner has already saved.
  why_videoUrl: 'https://www.youtube.com/embed/ZBnLtKpF3l8?start=64&autoplay=1&mute=1&loop=1&playlist=ZBnLtKpF3l8',
}

function Field({
  label,
  fieldKey,
  multiline,
  values,
  onChange,
}: {
  label: string
  fieldKey: string
  multiline?: boolean
  values: Record<string, string>
  onChange: (key: string, val: string) => void
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      {multiline ? (
        <Textarea
          value={values[fieldKey] ?? ''}
          onChange={(e) => onChange(fieldKey, e.target.value)}
          rows={2}
        />
      ) : (
        <Input
          value={values[fieldKey] ?? ''}
          onChange={(e) => onChange(fieldKey, e.target.value)}
        />
      )}
    </div>
  )
}

export default function AdminHomepagePage() {
  const [values, setValues] = useState<Record<string, string>>(HOMEPAGE_DEFAULTS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!db) { setLoading(false); return }
    getDoc(doc(db, 'settings', 'homepage'))
      .then((snap) => {
        if (snap.exists()) setValues({ ...HOMEPAGE_DEFAULTS, ...snap.data() as Record<string, string> })
      })
      .catch(console.error)
      .finally(() => setLoading(false))
  }, [])

  const set = (key: string, value: string) =>
    setValues((prev) => ({ ...prev, [key]: value }))

  const handleSave = async () => {
    if (!db) return
    setSaving(true)
    try {
      await setDoc(doc(db, 'settings', 'homepage'), values)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      console.error(e)
      alert('שגיאה בשמירה')
    } finally {
      setSaving(false)
    }
  }

  const f = (label: string, fieldKey: string, multiline = false) => (
    <Field label={label} fieldKey={fieldKey} multiline={multiline} values={values} onChange={set} />
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-yellow-500" />
      </div>
    )
  }

  return (
    <div dir="rtl">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-gray-900 mb-2">ניהול תוכן דף הבית</h1>
          <p className="text-gray-600">עריכת טקסטים בכל הסקציות</p>
        </div>
        <Button
          className={`px-8 text-white ${saved ? 'bg-green-500 hover:bg-green-500' : 'bg-yellow-500 hover:bg-yellow-600'}`}
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : <Save className="w-4 h-4 ml-2" />}
          {saved ? 'נשמר!' : 'שמור הכל'}
        </Button>
      </div>

      <div className="space-y-6">

        {/* ── Hero ── */}
        <div className="bg-white rounded-2xl shadow-lg p-6">
          <h2 className="text-xl font-bold text-gray-900 mb-5 pb-3 border-b flex items-center gap-2">
            <span className="text-2xl">🦸</span> Hero — חלק עליון
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {f('טקסט תג (badge)', 'hero_badge')}
            {f('טקסט כפתור', 'hero_ctaText')}
            {f('כותרת שורה 1', 'hero_title1')}
            {f('כותרת שורה 2 (בצהוב)', 'hero_title2')}
            {f('כתובית (subtitle)', 'hero_subtitle')}
            {f('תיאור שורה 1', 'hero_desc1')}
            {f('תיאור שורה 2', 'hero_desc2')}
          </div>
        </div>

        {/* ── מהדפוס שלנו ── */}
        <div className="bg-white rounded-2xl shadow-lg p-6">
          <h2 className="text-xl font-bold text-gray-900 mb-5 pb-3 border-b flex items-center gap-2">
            <span className="text-2xl">🎬</span> מהדפוס שלנו — סרטון
          </h2>
          <div className="grid grid-cols-1 gap-4">
            {f('קישור וידאו YouTube (embed URL) — מהדפוס שלנו', 'why_videoUrl')}
          </div>
        </div>

      </div>
    </div>
  )
}
