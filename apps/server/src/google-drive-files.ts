import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from './index'

type FileContext = {
  token(): Promise<string>
  box: { open(value: string): Promise<string>; seal(value: string): Promise<string> }
}
const driveId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/)
const selection = z.strictObject({ fileId: driveId, resourceKey: driveId.optional() })
const permission = selection.extend({ mimeType: z.string(), expires: z.number() })
const preview = z.strictObject({
  grant: z.string().max(4096),
  action: z.enum(['document', 'text', 'pdf', 'slides', 'thumbnail', 'sheet']),
  page: z.string().regex(/^[a-zA-Z0-9_:-]{1,256}$/).optional(),
  fields: z.string().max(1024).optional(),
  ranges: z.string().max(512).optional(),
})
const drive = 'https://www.googleapis.com/drive/v3/files/'

async function read(url: string, token: string, file: z.infer<typeof selection>) {
  const headers = new Headers({ Authorization: 'Bearer ' + token })
  if (file.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', file.fileId + '/' + file.resourceKey)
  const response = await fetch(url, { headers, redirect: 'error' })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 403 || response.status === 404) throw new HTTPException(403, { message: 'Check your access to this file in Google Drive.' })
    if (response.status === 429) throw new HTTPException(429, { message: 'Google is busy. Try again in a minute.' })
    throw new HTTPException(502, { message: 'Google could not load this file.' })
  }
  return response
}

export async function authorizeFile(c: Context<AppEnv>, context: FileContext) {
  const input = selection.safeParse(await c.req.json().catch(() => null))
  if (!input.success) throw new HTTPException(400, { message: 'Invalid Drive selection.' })
  const file = input.data
  const response = await read(drive + file.fileId + '?supportsAllDrives=true&fields=id,name,mimeType,trashed', await context.token(), file)
  const { id, name, mimeType, trashed } = await response.json<{ id: string; name: string; mimeType: string; trashed: boolean }>()
  if (id !== file.fileId || !name || !mimeType || trashed || mimeType === 'application/vnd.google-apps.folder') {
    throw new HTTPException(403, { message: 'This Drive file is unavailable.' })
  }
  const grant = await context.box.seal(JSON.stringify({ ...file, mimeType, expires: Date.now() + 60 * 60_000 }))
  return c.json({ name, mimeType, grant })
}

// Only construct read operations on the verified file. Never forward a browser URL.
function endpoint(file: z.infer<typeof permission>, input: z.infer<typeof preview>) {
  const id = file.fileId
  switch (file.mimeType) {
    case 'application/vnd.google-apps.document':
      if (input.action === 'document') return 'https://docs.googleapis.com/v1/documents/' + id + '?includeTabsContent=true'
      if (input.action === 'text') return drive + id + '/export?mimeType=text%2Fplain'
      break
    case 'application/pdf':
      if (input.action === 'pdf') return drive + id + '?alt=media&supportsAllDrives=true'
      break
    case 'application/vnd.google-apps.spreadsheet':
      if (input.action === 'sheet' && input.fields) {
        const params = new URLSearchParams({ fields: input.fields })
        if (input.ranges) params.set('ranges', input.ranges)
        return 'https://sheets.googleapis.com/v4/spreadsheets/' + id + '?' + params
      }
      break
    case 'application/vnd.google-apps.presentation': {
      const base = 'https://slides.googleapis.com/v1/presentations/' + id
      if (input.action === 'slides') return base + '?fields=slides(objectId)'
      if (input.action === 'thumbnail' && input.page) return base + '/pages/' + encodeURIComponent(input.page) + '/thumbnail?thumbnailProperties.thumbnailSize=LARGE'
    }
  }
  throw new HTTPException(403, { message: 'Preview unavailable for this file.' })
}

export async function previewFile(c: Context<AppEnv>, context: FileContext) {
  const input = preview.safeParse(await c.req.json().catch(() => null))
  if (!input.success) throw new HTTPException(400, { message: 'Invalid preview request.' })
  let file
  try {
    file = permission.parse(JSON.parse(await context.box.open(input.data.grant)))
  } catch { throw new HTTPException(403, { message: 'Select this file again in Google Drive.' }) }
  if (file.expires <= Date.now()) throw new HTTPException(409, { message: 'File authorization expired.' })
  const url = endpoint(file, input.data)
  let response = await read(url, await context.token(), file)
  let type = input.data.action === 'pdf' ? 'application/pdf' : input.data.action === 'text' ? 'text/plain' : 'application/json'
  if (input.data.action === 'thumbnail') {
    const { contentUrl } = await response.json<{ contentUrl: string }>()
    const image = new URL(contentUrl)
    if (image.protocol !== 'https:' || !image.hostname.endsWith('.googleusercontent.com') || image.port || image.username || image.password) {
      throw new HTTPException(502, { message: 'Invalid slide image.' })
    }
    response = await fetch(image.href, { redirect: 'error' })
    type = response.headers.get('Content-Type') ?? ''
    if (!response.ok || !/^image\/(png|jpeg|webp)$/i.test(type)) throw new HTTPException(502, { message: 'Slide image unavailable.' })
  }
  return new Response(response.body, { headers: {
    'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  } })
}
