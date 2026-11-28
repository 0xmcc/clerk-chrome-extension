// "Make explainer video": read the page the user is on, open the film player tab,
// and ask the backend (Claude Opus 5.5) to write the film.

export interface FilmPage {
  url: string
  title: string
  text: string
}

export interface FilmJob {
  status: "pending" | "ready" | "failed"
  page: FilmPage
  html?: string
  treatment?: string | null
  error?: string
  createdAt: number
}

export const filmJobKey = (id: string) => `pageFilm:${id}`

// Runs inside the page via chrome.scripting.executeScript, so it must be self-contained.
export function readPageForFilm(): FilmPage {
  const root = document.querySelector("article") || document.querySelector("main") || document.body
  const text = ((root as HTMLElement).innerText || root.textContent || "").replace(/\n{3,}/g, "\n\n").trim()
  return { url: location.href, title: document.title, text }
}

type ChromeLike = Pick<typeof chrome, "scripting" | "storage" | "tabs" | "runtime">

export async function startPageFilm(
  tabId: number,
  api: ChromeLike = chrome,
  newId: () => string = () => crypto.randomUUID()
): Promise<string> {
  const [res] = await api.scripting.executeScript({ target: { tabId }, func: readPageForFilm })
  const page = res?.result as FilmPage | undefined
  if (!page || !page.text || !page.text.trim()) throw new Error("This page has no readable text to make a film from.")

  const id = newId()
  const job: FilmJob = { status: "pending", page, createdAt: Date.now() }
  await api.storage.local.set({ [filmJobKey(id)]: job })
  await api.tabs.create({ url: api.runtime.getURL(`tabs/film.html?id=${id}`) })
  return id
}

export async function requestFilm(
  page: FilmPage,
  { token, baseUrl, fetchFn = fetch }: { token: string; baseUrl: string; fetchFn?: typeof fetch }
): Promise<{ html: string; treatment: string | null }> {
  const res = await fetchFn(`${baseUrl.replace(/\/$/, "")}/v1/page-film`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(page)
  })
  let body: { html?: string; treatment?: string | null; error?: string } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new Error(body.error || `The film service answered ${res.status}.`)
  if (!body.html) throw new Error("The film service replied but sent no film.")
  return { html: body.html, treatment: body.treatment ?? null }
}
