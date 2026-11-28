import { describe, expect, it, vi } from "vitest"

import { filmJobKey, readPageForFilm, requestFilm, startPageFilm } from "./pageFilm"

describe("readPageForFilm (runs inside the page)", () => {
  it("prefers the article text", () => {
    document.title = "Cinderella"
    document.body.innerHTML = "<nav>Menu</nav><article><p>Once upon a time.</p></article>"
    const page = readPageForFilm()
    expect(page.title).toBe("Cinderella")
    expect(page.text).toContain("Once upon a time.")
    expect(page.text).not.toContain("Menu")
  })
})

function fakeChrome(pageText: string) {
  const store: Record<string, unknown> = {}
  return {
    store,
    api: {
      scripting: { executeScript: vi.fn(async () => [{ result: { url: "https://a.com/x", title: "X", text: pageText } }]) },
      storage: { local: { set: vi.fn(async (o: Record<string, unknown>) => Object.assign(store, o)) } },
      tabs: { create: vi.fn(async () => ({})) },
      runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` }
    }
  }
}

describe("startPageFilm", () => {
  it("saves the page and opens the player tab", async () => {
    const { api, store } = fakeChrome("A long enough page about something.")
    const id = await startPageFilm(7, api as never, () => "job1")
    expect(id).toBe("job1")
    expect(store[filmJobKey("job1")]).toMatchObject({ status: "pending", page: { title: "X" } })
    expect(api.tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://abc/tabs/film.html?id=job1" })
  })

  it("refuses a page with no text and opens nothing", async () => {
    const { api } = fakeChrome("   ")
    await expect(startPageFilm(7, api as never, () => "job2")).rejects.toThrow(/no readable text/i)
    expect(api.tabs.create).not.toHaveBeenCalled()
  })
})

describe("requestFilm", () => {
  const page = { url: "https://a.com/x", title: "X", text: "words" }
  const ok = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))

  it("returns the film html", async () => {
    const fetchFn = ok({ html: "<html>film</html>", treatment: "embers" })
    const film = await requestFilm(page, { token: "t", baseUrl: "http://api", fetchFn })
    expect(film.html).toBe("<html>film</html>")
    expect(fetchFn).toHaveBeenCalledWith("http://api/v1/page-film", expect.objectContaining({ method: "POST" }))
  })

  it("surfaces the backend's reason when it fails", async () => {
    const fetchFn = ok({ error: "Claude replied but wrote no film." }, 502)
    await expect(requestFilm(page, { token: "t", baseUrl: "http://api", fetchFn })).rejects.toThrow(/no film/)
  })

  it("treats a 200 with no html as a failure", async () => {
    const fetchFn = ok({ treatment: "x" })
    await expect(requestFilm(page, { token: "t", baseUrl: "http://api", fetchFn })).rejects.toThrow(/no film/i)
  })

  it("passes through a network crash", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("Failed to fetch")
    })
    await expect(requestFilm(page, { token: "t", baseUrl: "http://api", fetchFn })).rejects.toThrow("Failed to fetch")
  })
})

import { wrapFilmHtml } from "./filmPlayerBridge"

describe("wrapFilmHtml", () => {
  it("adds the error relay in head and the controller after the film's own scripts", () => {
    const out = wrapFilmHtml("<html><head></head><body><script>window.film={duration:5,seek(){}}</script></body></html>")
    expect(out.indexOf("addEventListener('error'")).toBeLessThan(out.indexOf("window.film={"))
    expect(out.indexOf("post({type:'ready'")).toBeGreaterThan(out.indexOf("window.film={"))
    expect(out.trim().endsWith("</html>")).toBe(true)
  })
})
