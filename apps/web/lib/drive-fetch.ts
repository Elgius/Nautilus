import { previewToken, type DriveFile } from './google-picker'

const googleApis = new Set(['docs.googleapis.com', 'sheets.googleapis.com', 'slides.googleapis.com', 'www.googleapis.com'])

export async function driveFetch(file: DriveFile, url: string, signal: AbortSignal): Promise<Response> {
  const target = new URL(url)
  if (target.protocol !== 'https:' || !googleApis.has(target.host)) throw new Error('Invalid Google API address.')
  const request = (token: string) => {
    const headers = new Headers({ Authorization: 'Bearer ' + token })
    if (file.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', file.googleId + '/' + file.resourceKey)
    return fetch(url, { signal, headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
  }
  signal.throwIfAborted()
  const token = await previewToken(file)
  let response = await request(token)
  if (response.status === 401) {
    signal.throwIfAborted()
    response = await request(await previewToken(file, token))
  }
  if (response.ok) return response
  if (response.status === 401) throw new Error('Reconnect Google Drive in Settings.')
  if (response.status === 403 || response.status === 404) throw new Error('This file is unavailable. Check your access in Google Drive.')
  if (response.status === 429) throw new Error('Google is busy. Refresh the preview in a minute.')
  throw new Error('Google could not load this preview. Try refreshing it.')
}
