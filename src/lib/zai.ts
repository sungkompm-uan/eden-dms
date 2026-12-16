// ============================================================
// BigBot Agent API client กลาง — ใช้ร่วมกันทุก route ฝั่ง backend
// เปิดเผยเฉพาะผ่านชั้น server ไม่เรียก BigBot จาก browser
// ============================================================

type ChatMessage = {
  role: 'system' | 'assistant' | 'user'
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

type ChatCompletionRequest = {
  messages: ChatMessage[]
  model?: string
  thinking?: { type: 'disabled' }
}

type ChatCompletion = {
  choices: Array<{ message?: { content?: string } }>
}

type BigBotClient = {
  chat: {
    completions: {
      create: (request: ChatCompletionRequest) => Promise<ChatCompletion>
      createVision: (request: ChatCompletionRequest) => Promise<ChatCompletion>
    }
  }
  functions: {
    invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>
  }
  audio: {
    asr: {
      create: (request: { file_base64: string }) => Promise<{ text?: string }>
    }
  }
}

function baseUrl(): string {
  return (process.env.BASE_URL || 'https://bigbotagent.com/api/v1/users/v1').replace(/\/+$/, '')
}

function apiKey(): string {
  const key = process.env.BIGBOT_API_KEY || ''
  if (!key) {
    throw new Error('ยังไม่ได้ตั้งค่า BIGBOT_API_KEY')
  }
  return key
}

async function createCompletion(request: ChatCompletionRequest): Promise<ChatCompletion> {
  const key = apiKey()
  const model = process.env.BIGBOT_MODEL || 'gemini-3.5-flash-lite'
  const response = await fetch(`${baseUrl()}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: request.messages,
    }),
  })

  const text = await response.text()
  if (!response.ok) {
    let detail = text
    try {
      const parsed = JSON.parse(text)
      detail = parsed.error?.message || parsed.message || text
    } catch {}
    throw new Error(`BigBot Agent API error (${response.status}): ${detail}`)
  }

  try {
    const parsed = JSON.parse(text) as Partial<ChatCompletion>
    return { choices: parsed.choices || [] }
  } catch {
    throw new Error('BigBot Agent API ส่งผลลัพธ์ที่ไม่ใช่ JSON')
  }
}

const bigBotClient: BigBotClient = {
  chat: {
    completions: {
      create: createCompletion,
      createVision: createCompletion,
    },
  },
  functions: {
    invoke: async (name, args) => {
      if (name === 'page_reader') {
        const url = String(args.url || '')
        if (!url) return null
        const response = await fetch(url, {
          headers: { 'user-agent': 'EDEN-DMS-Assistant/1.0' },
          signal: AbortSignal.timeout(15_000),
        })
        if (!response.ok) throw new Error(`Page fetch failed (${response.status})`)
        const html = await response.text()
        return {
          data: {
            title: '',
            html,
            publishedTime: '',
          },
        }
      }

      if (name === 'web_search') {
        const query = String(args.query || '').trim()
        const num = Math.min(Number(args.num || 6), 10)
        if (!query) return []
        const decodeXml = (value: string) =>
          value
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
        const searchRss = async (term: string, channel: 'news' | 'web') => {
          const path = channel === 'news' ? '/news/search' : '/search'
          const response = await fetch(`https://www.bing.com${path}?format=rss&count=${num}&setlang=th-TH&cc=TH&q=${encodeURIComponent(term)}`, {
            headers: { 'user-agent': 'EDEN-DMS-Assistant/1.0' },
            signal: AbortSignal.timeout(15_000),
          })
          if (!response.ok) throw new Error(`Web search failed (${response.status})`)
          const xml = await response.text()
          const items: Array<{ name: string; url: string; snippet: string; host_name: string; date: string | null }> = []
          for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
            const item = match[1]
            const title = item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || ''
            const href = item.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || ''
            const snippet = item.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || ''
            const pubDate = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || ''
            try {
              const feedUrl = new URL(decodeXml(href))
              const url = feedUrl.hostname.endsWith('bing.com') && feedUrl.searchParams.has('url')
                ? feedUrl.searchParams.get('url')!
                : feedUrl.toString()
              if (!/^https?:\/\//i.test(url)) continue
              const parsedUrl = new URL(url)
              items.push({
                name: decodeXml(title),
                url,
                snippet: decodeXml(snippet),
                host_name: parsedUrl.hostname,
                date: pubDate ? decodeXml(pubDate) : null,
              })
              if (items.length >= num) break
            } catch {}
          }
          return items
        }

        const officialDomains = [
          'ddpm.go.th',
          'disaster.go.th',
          'tmd.go.th',
          'rid.go.th',
          'dmr.go.th',
          'ddc.moph.go.th',
          'pcd.go.th',
          'dnp.go.th',
          'thaiwater.net',
        ]
        const [newsResults, webResults] = await Promise.all([
          searchRss(query, 'news').catch((error) => {
            console.warn('[bigbot] disaster news search unavailable:', error)
            return []
          }),
          searchRss(query, 'web'),
        ])
        const seen = new Set<string>()
        return [...newsResults, ...webResults].filter((result) => {
          const key = result.url.toLowerCase()
          if (seen.has(key)) return false
          seen.add(key)
          return true
        }).sort((a, b) => {
          const aOfficial = officialDomains.some((domain) => a.host_name === domain || a.host_name.endsWith(`.${domain}`))
          const bOfficial = officialDomains.some((domain) => b.host_name === domain || b.host_name.endsWith(`.${domain}`))
          return Number(bOfficial) - Number(aOfficial)
        }).slice(0, num)
      }

      throw new Error(`BigBot Agent ไม่รองรับ function '${name}'`)
    },
  },
  audio: {
    asr: {
      create: async () => {
        throw new Error('BigBot Agent ยังไม่ได้กำหนด ASR endpoint สำหรับแปลงเสียงเป็นข้อความ')
      },
    },
  },
}

export async function getZAI(): Promise<BigBotClient> {
  return bigBotClient
}

export function resetZAI() {}

export async function withZaiRetry<T>(fn: (zai: BigBotClient) => Promise<T>): Promise<T> {
  return fn(await getZAI())
}
