// Sandboxed page that hosts one generated film. When the player tab sends the film's
// HTML it loads it into a fresh inner frame (so the film sizes itself against the
// real frame), and relays messages between the player tab and the film.
import { FILM_MSG_SOURCE, wrapFilmHtml } from "~lib/filmPlayerBridge"

let inner: HTMLIFrameElement | null = null

window.addEventListener("message", (event) => {
  const data = event.data as { source?: string; type?: string; html?: string }
  if (inner && event.source === inner.contentWindow) {
    if (data?.source === FILM_MSG_SOURCE) window.parent.postMessage(data, "*")
    return
  }
  if (event.source !== window.parent) return
  if (data?.type === "load" && typeof data.html === "string" && !inner) {
    document.documentElement.style.cssText = "margin:0;height:100%;background:#000"
    document.body.style.cssText = "margin:0;height:100%;overflow:hidden"
    inner = document.createElement("iframe")
    inner.style.cssText = "border:0;width:100%;height:100%;display:block"
    inner.srcdoc = wrapFilmHtml(data.html)
    document.body.replaceChildren(inner)
    return
  }
  inner?.contentWindow?.postMessage(data, "*")
})
window.parent.postMessage({ source: FILM_MSG_SOURCE, type: "sandbox-ready" }, "*")

export default function FilmSandbox() {
  return null
}
