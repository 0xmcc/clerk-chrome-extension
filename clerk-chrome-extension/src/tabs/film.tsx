// Player tab for "Make explainer video". Asks the backend for the film once,
// keeps it in local storage so a reload doesn't pay again, then plays it in the
// sandboxed frame with play / scrub / save-as-video controls.
import { useCallback, useEffect, useRef, useState } from "react"

import { API_BASE_URL } from "~config/api"
import { FILM_MSG_SOURCE } from "~lib/filmPlayerBridge"
import { filmJobKey, requestFilm, type FilmJob } from "~lib/pageFilm"
import { requestClerkToken } from "~utils/clerk"

const id = new URLSearchParams(location.search).get("id") || ""
const key = filmJobKey(id)
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`

async function loadJob(): Promise<FilmJob | null> {
  const got = await chrome.storage.local.get(key)
  return (got[key] as FilmJob) ?? null
}
async function saveJob(job: FilmJob) {
  await chrome.storage.local.set({ [key]: job })
}

export default function FilmTab() {
  const [job, setJob] = useState<FilmJob | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [frameError, setFrameError] = useState<string | null>(null)
  const [recording, setRecording] = useState<"idle" | "recording" | "saving">("idle")
  const frameRef = useRef<HTMLIFrameElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)

  const send = useCallback((msg: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(msg, "*")
  }, [])

  // Fetch the film (once per job).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const current = await loadJob()
      if (!current) {
        setJob({ status: "failed", error: "This film link has expired.", page: { url: "", title: "", text: "" }, createdAt: Date.now() })
        return
      }
      setJob(current)
      document.title = `Film · ${current.page.title || "page"}`
      if (current.status !== "pending" || (current as FilmJob & { requestedAt?: number }).requestedAt) return
      await saveJob({ ...current, requestedAt: Date.now() } as FilmJob)
      try {
        const token = await Promise.race([
          requestClerkToken(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Couldn't confirm you're signed in. Open the extension popup, sign in, and try again.")), 20000)
          )
        ])
        const film = await requestFilm(current.page, { token, baseUrl: API_BASE_URL })
        const done: FilmJob = { ...current, status: "ready", html: film.html, treatment: film.treatment }
        await saveJob(done)
        if (!cancelled) setJob(done)
      } catch (err) {
        const failed: FilmJob = { ...current, status: "failed", error: err instanceof Error ? err.message : String(err) }
        await saveJob(failed)
        if (!cancelled) setJob(failed)
      }
    })()
    const onChange = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes[key]?.newValue) setJob(changes[key].newValue as FilmJob)
    }
    chrome.storage.onChanged.addListener(onChange)
    return () => {
      cancelled = true
      chrome.storage.onChanged.removeListener(onChange)
    }
  }, [])

  useEffect(() => {
    if (job?.status !== "pending") return
    const started = job.createdAt
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [job?.status, job?.createdAt])

  // Talk to the sandbox.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { source?: string; type?: string; duration?: number; t?: number; error?: string }
      if (d?.source !== FILM_MSG_SOURCE || e.source !== frameRef.current?.contentWindow) return
      if (d.type === "sandbox-ready" && job?.html) send({ type: "load", html: job.html })
      if (d.type === "ready") setDuration(d.duration || 0)
      if (d.type === "time") setTime(d.t || 0)
      if (d.type === "ended") {
        setTime(d.t || 0)
        setPlaying(false)
        recorderRef.current?.stop()
      }
      if (d.type === "error") setFrameError(d.error || "The film hit an error.")
    }
    window.addEventListener("message", onMsg)
    return () => window.removeEventListener("message", onMsg)
  }, [job?.html, send])

  const togglePlay = () => {
    send({ type: playing ? "pause" : "play" })
    setPlaying(!playing)
  }

  const saveHtml = () => {
    if (!job?.html) return
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([job.html], { type: "text/html" }))
    a.download = `${(job.page.title || "film").replace(/[^\w\- ]+/g, "").slice(0, 60).trim() || "film"}.html`
    a.click()
  }

  // Record the film as it plays: capture this tab, crop to the film, play from the top.
  const saveVideo = async () => {
    const frame = frameRef.current
    if (!frame || !duration) return
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30, displaySurface: "browser" },
        audio: false,
        preferCurrentTab: true
      } as DisplayMediaStreamOptions)
      const [track] = stream.getVideoTracks()
      const CropTarget = (window as unknown as { CropTarget?: { fromElement(el: Element): Promise<unknown> } }).CropTarget
      if (CropTarget && "cropTo" in track) await (track as unknown as { cropTo(t: unknown): Promise<void> }).cropTo(await CropTarget.fromElement(frame))
      const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || ""
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 })
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      rec.onstop = () => {
        setRecording("saving")
        stream.getTracks().forEach((t) => t.stop())
        const ext = mime.startsWith("video/mp4") ? "mp4" : "webm"
        const a = document.createElement("a")
        a.href = URL.createObjectURL(new Blob(chunks, { type: mime || "video/webm" }))
        a.download = `${(job?.page.title || "film").replace(/[^\w\- ]+/g, "").slice(0, 60).trim() || "film"}.${ext}`
        a.click()
        recorderRef.current = null
        setRecording("idle")
      }
      recorderRef.current = rec
      send({ type: "pause" })
      send({ type: "seek", t: 0 })
      await new Promise((r) => setTimeout(r, 400))
      rec.start(1000)
      setRecording("recording")
      send({ type: "play" })
      setPlaying(true)
    } catch (err) {
      setFrameError(`Couldn't record: ${err instanceof Error ? err.message : String(err)}`)
      setRecording("idle")
    }
  }

  const recordingNow = recording !== "idle"
  return (
    <div style={S.page}>
      <header style={{ ...S.header, opacity: recordingNow ? 0.25 : 1 }}>
        <div style={S.kicker}>Explainer film</div>
        <h1 style={S.title}>{job?.page.title || "…"}</h1>
        {job?.page.url ? (
          <a href={job.page.url} style={S.link} target="_blank" rel="noreferrer">
            {job.page.url}
          </a>
        ) : null}
      </header>

      {job?.status === "pending" ? (
        <div style={S.wait}>
          <div style={S.pulse} />
          <p style={S.waitTitle}>Claude is writing your film</p>
          <p style={S.waitSub}>It reads the page, invents a visual idea for it, and draws every frame in code. This usually takes two to five minutes. {elapsed > 0 ? fmt(elapsed) : ""}</p>
        </div>
      ) : null}

      {job?.status === "failed" ? (
        <div style={S.wait}>
          <p style={S.waitTitle}>No film this time</p>
          <p style={S.waitSub}>{job.error}</p>
        </div>
      ) : null}

      {job?.status === "ready" ? (
        <>
          <div style={S.screen}>
            <iframe ref={frameRef} title="film" src={chrome.runtime.getURL("sandboxes/film.html")} style={S.frame} />
          </div>
          {frameError ? <p style={S.error}>{frameError}</p> : null}
          <div style={{ ...S.controls, opacity: recordingNow ? 0.25 : 1 }}>
            <button style={S.play} onClick={togglePlay} disabled={!duration || recordingNow}>
              {playing ? "Pause" : "Play"}
            </button>
            <input
              type="range" min={0} max={duration || 1} step={0.01} value={time} disabled={!duration || recordingNow}
              onChange={(e) => send({ type: "seek", t: Number(e.target.value) })}
              style={{ flex: 1 }}
            />
            <span style={S.time}>{fmt(time)} / {fmt(duration)}</span>
            <button style={S.btn} onClick={saveVideo} disabled={!duration || recordingNow}>
              {recording === "recording" ? "Recording…" : recording === "saving" ? "Saving…" : "Save video"}
            </button>
            <button style={S.btn} onClick={saveHtml} disabled={recordingNow}>Save film</button>
          </div>
          {job.treatment ? <p style={{ ...S.treatment, opacity: recordingNow ? 0.25 : 1 }}>{job.treatment}</p> : null}
        </>
      ) : null}
    </div>
  )
}

const S: Record<string, React.CSSProperties> = {
  page: { minHeight: "100vh", margin: 0, background: "#0b0a0c", color: "#ece6df", fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", padding: "28px 40px 48px", boxSizing: "border-box" },
  header: { maxWidth: 1280, margin: "0 auto 18px", transition: "opacity .3s" },
  kicker: { fontSize: 12, letterSpacing: 2, textTransform: "uppercase", color: "#a59a8e" },
  title: { fontSize: 26, fontWeight: 600, margin: "6px 0 4px" },
  link: { fontSize: 13, color: "#8fa8c8", textDecoration: "none" },
  screen: { maxWidth: 1280, margin: "0 auto", aspectRatio: "16 / 9", background: "#000", borderRadius: 10, overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,.5)" },
  frame: { width: "100%", height: "100%", border: 0, display: "block" },
  controls: { maxWidth: 1280, margin: "14px auto 0", display: "flex", alignItems: "center", gap: 12, transition: "opacity .3s" },
  play: { padding: "9px 22px", borderRadius: 8, border: 0, background: "#ece6df", color: "#111", fontWeight: 600, cursor: "pointer" },
  btn: { padding: "9px 16px", borderRadius: 8, border: "1px solid #3a3540", background: "transparent", color: "#ece6df", cursor: "pointer" },
  time: { fontVariantNumeric: "tabular-nums", fontSize: 13, color: "#a59a8e", minWidth: 90, textAlign: "right" },
  treatment: { maxWidth: 1280, margin: "18px auto 0", fontSize: 14, lineHeight: 1.6, color: "#a59a8e" },
  wait: { maxWidth: 640, margin: "12vh auto 0", textAlign: "center" },
  pulse: { width: 14, height: 14, borderRadius: 7, background: "#ffb36b", margin: "0 auto 18px", boxShadow: "0 0 30px #ff8a3d" },
  waitTitle: { fontSize: 22, margin: "0 0 8px" },
  waitSub: { fontSize: 15, lineHeight: 1.6, color: "#a59a8e" },
  error: { maxWidth: 1280, margin: "10px auto 0", color: "#ff9b8a", fontSize: 14 }
}
