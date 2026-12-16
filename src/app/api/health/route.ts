// ============================================================
// EDEN DMS — Health endpoint (Task 29 — จากแผน Modernization บทที่ 7.5)
// ตรวจความพร้อมของระบบ: ฐานข้อมูล + AI engine config
// เปิดให้เรียกได้โดยไม่ต้อง login (ไม่มีข้อมูลส่วนบุคคล) —
// ใช้สำหรับ monitoring / docker healthcheck / K8s probes ในอนาคต
// ============================================================
import { NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const checks: Record<string, string> = {}

  // ฐานข้อมูล — SELECT 1 แบบง่ายที่สุด
  try {
    await db.$queryRaw`SELECT 1`
    checks.database = 'ok'
  } catch (e) {
    checks.database = `fail: ${e instanceof Error ? e.message.slice(0, 100) : 'unknown'}`
  }

  // AI engine — BigBot Agent; ไม่เรียกจริงใน health check เพื่อไม่เสียเครดิต
  checks.ai_engine = process.env.BIGBOT_API_KEY
    ? 'ok'
    : 'degraded: missing BIGBOT_API_KEY'

  const overall = Object.values(checks).every((v) => v.startsWith('ok')) ? 'ok' : 'degraded'

  return NextResponse.json(
    {
      status: overall,
      app: 'EDEN DMS',
      timestamp: new Date().toISOString(),
      checks,
    },
    { status: overall === 'ok' ? 200 : 503 },
  )
}
